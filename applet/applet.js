const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const St = imports.gi.St;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const Clutter = imports.gi.Clutter;
const Mainloop = imports.mainloop;
const Util = imports.misc.util;
const Tooltips = imports.ui.tooltips;

const THEMES = {
    classic: {
        accountColors: ["#CC785C", "#E69A7B", "#F0AB8A", "#D88A6D", "#C47259"],
        panelOk:      "#8BC34A",
        panelWarn:    "#E69A7B",
        panelErr:     "#CC785C",
        activeDot:    "#8BC34A",
        indNull:      { bg: "rgba(128,128,128,0.3)",  border: "rgba(255,255,255,0.2)" },
        indOk:        { bg: "rgba(102,178,76,0.15)",   border: "rgba(102,178,76,0.3)" },
        indWarn:      { bg: "rgba(230,153,77,0.2)",    border: "rgba(230,153,77,0.4)" },
        indErr:       { bg: "rgba(204,76,51,0.2)",     border: "rgba(204,76,51,0.4)" },
        indHighlight: "rgba(100,149,237,0.6)",
        cssClass:     null
    },
    retro: {
        accountColors: ["#7F77DD", "#534AB7", "#AFA9EC", "#3C3489", "#9A94E8"],
        panelOk:      "#639922",
        panelWarn:    "#BA7517",
        panelErr:     "#E24B4A",
        activeDot:    "#639922",
        indNull:      { bg: "rgba(63,52,137,0.4)",    border: "rgba(127,119,221,0.25)" },
        indOk:        { bg: "rgba(99,153,34,0.18)",    border: "rgba(99,153,34,0.4)" },
        indWarn:      { bg: "rgba(186,117,23,0.2)",    border: "rgba(186,117,23,0.45)" },
        indErr:       { bg: "rgba(226,75,74,0.2)",     border: "rgba(226,75,74,0.45)" },
        indHighlight: "rgba(127,119,221,0.7)",
        cssClass:     "c2s-retro"
    }
};

const UPDATE_INTERVAL_SECONDS = 60;
const CREDENTIALS_PATH = GLib.build_filenamev([GLib.get_home_dir(), ".claude", ".credentials.json"]);

class C2SwitcherApplet extends Applet.TextIconApplet {

    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);

        this._metadata = metadata;
        this._iconPath = GLib.build_filenamev([GLib.get_tmp_dir(), "c2switcher-tray-icon.svg"]);
        this._iconFlip = false; // alternates to bust Cinnamon's icon cache
        this.set_applet_icon_symbolic_name("utilities-system-monitor"); // placeholder until first render
        this.set_applet_label("...");
        this.set_applet_tooltip("Claude Switcher");

        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);

        this._accounts = [];
        this._hasError = false;
        this._currentAccountIndex = null;
        this._sessionActive = false;
        this._lastAutoSwitchTime = 0;
        this._lastProcessingDetectedAt = 0; // sticky-lock timestamp
        this._credMonitor = null;
        this._autoAddTimer = null;
        this._lastKnownRefreshToken = this._readCurrentRefreshToken();
        this._c2switcherCmd = this._findCommand();

        this._themeName = this._loadThemePref();
        this._theme = THEMES[this._themeName];

        this._buildStaticMenu();
        this._applyThemeClass();
        this._setupCredentialsMonitor();
        this._refreshData();

        this._timerId = Mainloop.timeout_add_seconds(UPDATE_INTERVAL_SECONDS, () => {
            this._refreshData();
            return GLib.SOURCE_CONTINUE;
        });
    }

    _findCommand() {
        let paths = [
            GLib.build_filenamev([GLib.get_home_dir(), ".local", "bin", "c2switcher"]),
            "/usr/local/bin/c2switcher",
            "/usr/bin/c2switcher"
        ];
        for (let p of paths) {
            if (GLib.file_test(p, GLib.FileTest.EXISTS)) {
                return p;
            }
        }
        return "c2switcher";
    }

    on_applet_clicked() {
        if (!this.menu.isOpen) {
            // Refresh lock state on open
            this._sessionActive = this._isClaudeProcessing();
            this._updateOptimalButton();
            // Poll every 2 s while the popup is open so the lock icon
            // updates in real-time without waiting for the 60-s refresh.
            this._menuPollTimer = Mainloop.timeout_add(2000, () => {
                if (!this.menu.isOpen) {
                    this._menuPollTimer = null;
                    return GLib.SOURCE_REMOVE;
                }
                let prev = this._sessionActive;
                this._sessionActive = this._isClaudeProcessing();
                if (prev !== this._sessionActive) this._updateOptimalButton();
                return GLib.SOURCE_CONTINUE;
            });
        }
        this.menu.toggle();
    }

    on_applet_removed_from_panel() {
        if (this._timerId) {
            Mainloop.source_remove(this._timerId);
            this._timerId = null;
        }
        if (this._autoAddTimer) {
            Mainloop.source_remove(this._autoAddTimer);
            this._autoAddTimer = null;
        }
        if (this._menuPollTimer) {
            Mainloop.source_remove(this._menuPollTimer);
            this._menuPollTimer = null;
        }
        if (this._credMonitor) {
            this._credMonitor.cancel();
            this._credMonitor = null;
        }
    }

    // ── Credentials file monitoring ───────────────────────────────────

    _readCurrentRefreshToken() {
        try {
            let file = Gio.File.new_for_path(CREDENTIALS_PATH);
            if (!file.query_exists(null)) return null;
            let [ok, contents] = file.load_contents(null);
            if (!ok) return null;
            let text = new TextDecoder("utf-8").decode(contents);
            let creds = JSON.parse(text);
            return (creds.claudeAiOauth && creds.claudeAiOauth.refreshToken) || null;
        } catch (e) {
            return null;
        }
    }

    _setupCredentialsMonitor() {
        try {
            let file = Gio.File.new_for_path(CREDENTIALS_PATH);
            this._credMonitor = file.monitor_file(Gio.FileMonitorFlags.NONE, null);
            this._credMonitor.connect("changed", (monitor, changedFile, otherFile, eventType) => {
                if (eventType === Gio.FileMonitorEvent.CHANGED ||
                    eventType === Gio.FileMonitorEvent.CREATED) {
                    this._scheduleCredentialCheck();
                }
            });
        } catch (e) {
            global.logError("c2switcher: file monitor setup error: " + e.message);
        }
    }

    _scheduleCredentialCheck() {
        // Debounce: wait 1.5s for file to finish writing before acting
        if (this._autoAddTimer) {
            Mainloop.source_remove(this._autoAddTimer);
        }
        this._autoAddTimer = Mainloop.timeout_add(1500, () => {
            this._autoAddTimer = null;
            this._checkForNewAccount();
            return GLib.SOURCE_REMOVE;
        });
    }

    _checkForNewAccount() {
        let newRefreshToken = this._readCurrentRefreshToken();
        if (!newRefreshToken) {
            // Credentials cleared/missing - just refresh display
            this._refreshData();
            return;
        }

        if (newRefreshToken === this._lastKnownRefreshToken) {
            // Same account, just an access token refresh - update display only
            this._refreshData();
            return;
        }

        // Refresh token changed = new login detected
        this._lastKnownRefreshToken = newRefreshToken;
        try {
            Util.spawn_async([this._c2switcherCmd, "add"], () => {
                this._refreshData();
            });
        } catch (e) {
            global.logError("c2switcher: auto-add error: " + e.message);
            this._refreshData();
        }
    }

    // ── Theme toggle ─────────────────────────────────────────────────

    _loadThemePref() {
        try {
            let path = GLib.build_filenamev([GLib.get_home_dir(), ".c2switcher", "theme"]);
            let file = Gio.File.new_for_path(path);
            if (!file.query_exists(null)) return "retro";
            let [ok, contents] = file.load_contents(null);
            if (!ok) return "retro";
            let name = new TextDecoder("utf-8").decode(contents).trim();
            return THEMES[name] ? name : "retro";
        } catch (e) {
            return "retro";
        }
    }

    _saveThemePref(name) {
        try {
            let path = GLib.build_filenamev([GLib.get_home_dir(), ".c2switcher", "theme"]);
            GLib.file_set_contents(path, name);
        } catch (e) {
            global.logError("c2switcher: theme save error: " + e.message);
        }
    }

    _applyThemeClass() {
        this.menu.actor.remove_style_class_name("c2s-retro");
        if (this._theme.cssClass) {
            this.menu.actor.add_style_class_name(this._theme.cssClass);
        }
    }

    _toggleTheme() {
        this._themeName = (this._themeName === "retro") ? "classic" : "retro";
        this._theme = THEMES[this._themeName];
        this._saveThemePref(this._themeName);
        this._applyThemeClass();
        // Defer the rebuild past the current event cycle so Cinnamon doesn't
        // close the menu when actors are destroyed while a button-press-event
        // is still being processed.
        Mainloop.idle_add(() => {
            if (this._hasError) {
                this._showError();
            } else {
                this._updateUI();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    // ── Static menu skeleton ──────────────────────────────────────────

    _buildStaticMenu() {
        this.menu.removeAll();

        // Header row: title + refresh + optimal buttons
        let headerItem = new PopupMenu.PopupBaseMenuItem({ reactive: false });
        let headerBox = new St.BoxLayout({ x_expand: true });

        let titleBtn = new St.Button({ style_class: "c2s-title-btn" });
        titleBtn.set_child(new St.Label({
            text: "Claude Switcher",
            style_class: "c2s-title"
        }));
        titleBtn.connect("button-press-event", () => {
            this._toggleTheme();
            return Clutter.EVENT_STOP;
        });
        headerBox.add_actor(titleBtn);

        // Spacer
        let spacer = new St.Bin({ x_expand: true });
        headerBox.add(spacer, { expand: true });

        // Refresh button
        let refreshBtn = new St.Button({ style_class: "c2s-btn" });
        refreshBtn.set_child(new St.Icon({
            icon_name: "view-refresh-symbolic",
            icon_size: 16,
            style_class: "c2s-btn-icon"
        }));
        // Use button-press-event + EVENT_STOP to prevent the menu from closing
        refreshBtn.connect("button-press-event", () => {
            this.set_applet_label("...");
            this._refreshData();
            return Clutter.EVENT_STOP;
        });
        headerBox.add_actor(refreshBtn);

        // Optimal-switch button (stored as instance var so we can update its state)
        this._optimalBtn = new St.Button({ style_class: "c2s-btn" });
        this._optimalBtnIcon = new St.Icon({
            icon_name: "starred-symbolic",
            icon_size: 16,
            style_class: "c2s-btn-icon"
        });
        this._optimalBtn.set_child(this._optimalBtnIcon);
        this._optimalBtn.connect("button-press-event", () => {
            this._switchToOptimal();
            return Clutter.EVENT_STOP;
        });
        headerBox.add_actor(this._optimalBtn);

        headerItem.addActor(headerBox, { expand: true, span: -1 });
        this.menu.addMenuItem(headerItem);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        // Dynamic section (rebuilt on each data update)
        this._section = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._section);

        // Initial loading placeholder
        let loadingItem = new PopupMenu.PopupBaseMenuItem({ reactive: false });
        loadingItem.addActor(
            new St.Label({ text: "Loading usage data...", style_class: "c2s-status-text" }),
            { expand: true, span: -1 }
        );
        this._section.addMenuItem(loadingItem);
    }

    // ── Session detection ─────────────────────────────────────────────

    // Returns PIDs of Claude Code processes that are currently running.
    _getClaudePids() {
        let pids = [];
        try {
            let sessionsDir = GLib.build_filenamev([GLib.get_home_dir(), ".claude", "sessions"]);
            let dir = Gio.File.new_for_path(sessionsDir);
            if (!dir.query_exists(null)) return pids;

            let enumerator = dir.enumerate_children("standard::name", Gio.FileQueryInfoFlags.NONE, null);
            let fileInfo;
            while ((fileInfo = enumerator.next_file(null)) !== null) {
                let name = fileInfo.get_name();
                if (!name.endsWith(".json")) continue;
                try {
                    let sessionFile = dir.get_child(name);
                    let [ok, contents] = sessionFile.load_contents(null);
                    if (!ok) continue;
                    let text = new TextDecoder("utf-8").decode(contents);
                    let session = JSON.parse(text);
                    let pid = session.pid;
                    if (pid && GLib.file_test("/proc/" + pid, GLib.FileTest.EXISTS)) {
                        pids.push(pid);
                    }
                } catch (e) {}
            }
        } catch (e) {
            global.logError("c2switcher: session detect error: " + e.message);
        }
        return pids;
    }

    // Returns true if Claude Code is actively mid-request OR was recently active.
    //
    // Detection: any established TCP connection from Claude's PIDs to a non-localhost
    // host means a request is in flight. This covers all phases:
    //   • Sending the prompt       (Send-Q > 0, connection newly established)
    //   • Thinking / waiting       (both queues 0, but connection still ESTABLISHED)
    //   • Streaming the response   (Recv-Q > 0 intermittently)
    //
    // Sticky-lock: once any active connection is detected, the lock latches for
    // PROCESSING_LOCK_DECAY_MS (15 s). This covers the brief window after the
    // stream ends (connection closes) before the user is ready to switch, and the
    // edit-acceptance prompt shown after generation completes.
    _isClaudeProcessing() {
        const PROCESSING_LOCK_DECAY_MS = 15000;

        let pids = this._getClaudePids();
        if (pids.length === 0) {
            this._lastProcessingDetectedAt = 0; // reset when Claude exits
            return false;
        }

        let activeNow = false;
        try {
            let [ok, stdout] = GLib.spawn_command_line_sync("ss -tnHp state established");
            if (ok && stdout && stdout.length > 0) {
                let text = new TextDecoder("utf-8").decode(stdout);
                for (let line of text.split("\n")) {
                    if (!line.trim()) continue;
                    let isPidMatch = pids.some(pid =>
                        line.includes("pid=" + pid + ",") || line.includes("pid=" + pid + ")")
                    );
                    if (!isPidMatch) continue;

                    let parts = line.trim().split(/\s+/);
                    if (parts.length < 4) continue;

                    let remote = parts[3] || "";
                    if (remote.startsWith("127.") || remote.startsWith("[::1]")) continue;

                    // Any established external connection = request in flight.
                    // Queue sizes (Recv-Q/Send-Q) are NOT checked here because during
                    // the thinking phase the request has been sent and acknowledged
                    // (Send-Q=0) but the server hasn't streamed tokens yet (Recv-Q=0),
                    // so both queues read 0 even though Claude is actively processing.
                    activeNow = true;
                    break;
                }
            }
        } catch (e) {
            global.logError("c2switcher: connection check error: " + e.message);
        }

        if (activeNow) {
            this._lastProcessingDetectedAt = Date.now();
            return true;
        }

        // Sticky: stay locked for PROCESSING_LOCK_DECAY_MS after last detection
        return (Date.now() - this._lastProcessingDetectedAt) < PROCESSING_LOCK_DECAY_MS;
    }

    // True if any Claude process exists at all (used for auto-switch safety guard).
    _hasActiveSession() {
        return this._getClaudePids().length > 0;
    }

    _isCurrentAccountMaxed() {
        if (this._currentAccountIndex === null) return false;
        let acc = this._accounts.find(a => a.index === this._currentAccountIndex);
        if (!acc || !acc.usage) return false;

        // Rate-limited if 5-hour window is ≥ 95% or sonnet 7-day is ≥ 95%
        let fiveHour = acc.usage.five_hour;
        if (fiveHour && fiveHour.utilization !== null && fiveHour.utilization >= 95) return true;
        let sonnet = acc.usage.seven_day_sonnet;
        if (sonnet && sonnet.utilization !== null && sonnet.utilization >= 95) return true;
        return false;
    }

    // ── Data fetching ─────────────────────────────────────────────────

    _refreshData() {
        try {
            Util.spawn_async([this._c2switcherCmd, "usage", "--json"], (output) => {
                try {
                    if (output && output.trim()) {
                        this._accounts = JSON.parse(output.trim());
                        this._hasError = false;
                    } else {
                        this._hasError = true;
                    }
                } catch (e) {
                    global.logError("c2switcher: parse error: " + e.message);
                    this._hasError = true;
                }

                // Sequential: fetch current account after usage lands
                try {
                    Util.spawn_async([this._c2switcherCmd, "current", "--json"], (out) => {
                        try {
                            if (out && out.trim()) {
                                let parsed = JSON.parse(out.trim());
                                this._currentAccountIndex = (parsed && parsed.index !== undefined && !parsed.error)
                                    ? parsed.index
                                    : null;
                            } else {
                                this._currentAccountIndex = null;
                            }
                        } catch (e) {
                            this._currentAccountIndex = null;
                        }

                        // Lock = actively making API calls (not just Claude being open)
                        this._sessionActive = this._isClaudeProcessing();

                        let now = Date.now();
                        let cooldownOk = (now - this._lastAutoSwitchTime) > 300000; // 5 min cooldown
                        let hasOtherAccounts = this._accounts.length > 1;
                        let noSession = !this._hasActiveSession();

                        // Auto-recover: no active account selected → pick optimal.
                        // Only do this when Claude is not running (safe to swap credentials).
                        if (cooldownOk && this._accounts.length > 0 &&
                                this._currentAccountIndex === null && noSession) {
                            this._lastAutoSwitchTime = now;
                            this._autoSwitchToOptimal();
                            return;
                        }

                        // Auto-switch when current account is maxed (≥95%)
                        if (cooldownOk && hasOtherAccounts && this._isCurrentAccountMaxed()) {
                            // Case 1: No Claude process → switch immediately
                            // Case 2: Claude open but idle at prompt → switch between prompts
                            if (noSession || !this._sessionActive) {
                                this._lastAutoSwitchTime = now;
                                this._autoSwitchToOptimal();
                                return; // _autoSwitchToOptimal will call _refreshData again
                            }
                        }

                        if (this._hasError) {
                            this._showError();
                        } else {
                            this._updateUI();
                        }
                    });
                } catch (e) {
                    this._currentAccountIndex = null;
                    this._sessionActive = this._hasActiveSession();
                    if (this._hasError) {
                        this._showError();
                    } else {
                        this._updateUI();
                    }
                }
            });
        } catch (e) {
            global.logError("c2switcher: spawn error: " + e.message);
            this._hasError = true;
            this._showError();
        }
    }

    _autoSwitchToOptimal() {
        try {
            Util.spawn_async([this._c2switcherCmd, "optimal", "--json"], (output) => {
                this._lastKnownRefreshToken = this._readCurrentRefreshToken();
                this._refreshData();
            });
        } catch (e) {
            global.logError("c2switcher: auto-switch error: " + e.message);
            this._updateUI();
        }
    }

    // ── UI rebuild ────────────────────────────────────────────────────

    _updateOptimalButton() {
        if (!this._optimalBtn || !this._optimalBtnIcon) return;

        if (this._sessionActive) {
            // Locked: active session in progress
            this._optimalBtnIcon.set_icon_name("changes-prevent-symbolic");
            this._optimalBtn.set_opacity(140);
            new Tooltips.Tooltip(this._optimalBtn, "Switch locked: active Claude session\nWill auto-switch when session ends if account is maxed");
        } else {
            // Ready to switch
            this._optimalBtnIcon.set_icon_name("starred-symbolic");
            this._optimalBtn.set_opacity(255);
            new Tooltips.Tooltip(this._optimalBtn, "Switch to optimal account");
        }
    }

    _updateUI() {
        // Move key focus to the menu root before destroying items in _section.
        // If the focused actor is destroyed, Clutter sets key_focus = null, which
        // triggers PopupMenuManager._onKeyFocusChanged → _closeMenu().
        if (this.menu && this.menu.isOpen) {
            this.menu.actor.grab_key_focus();
        }
        this._section.removeAll();
        this._updatePanelLabel();
        this._updatePanelIcon();
        this._updateOptimalButton();

        if (this._accounts.length === 0) {
            let emptyItem = new PopupMenu.PopupBaseMenuItem({ reactive: false });
            emptyItem.addActor(
                new St.Label({ text: "No accounts found. Run: c2switcher add", style_class: "c2s-status-text" }),
                { expand: true, span: -1 }
            );
            this._section.addMenuItem(emptyItem);
            return;
        }

        // ── Usage bars section ────────────────────────────────────────
        let barsItem = new PopupMenu.PopupBaseMenuItem({ reactive: false });
        let barsBox = new St.BoxLayout({ vertical: true, style_class: "c2s-bars-section" });

        this._addBar(barsBox, "Sonnet Usage", "seven_day_sonnet");
        barsBox.add_actor(new St.Widget({ height: 10 }));
        this._addBar(barsBox, "Overall Usage (7d)", "seven_day");
        barsBox.add_actor(new St.Widget({ height: 6 }));
        this._addLegend(barsBox);

        barsItem.addActor(barsBox, { expand: true, span: -1 });
        this._section.addMenuItem(barsItem);

        this._section.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        // ── Account cards ─────────────────────────────────────────────
        for (let i = 0; i < this._accounts.length; i++) {
            this._addAccountCard(this._accounts[i], i);
        }
    }

    _updatePanelLabel() {
        let totalSonnet = 0;
        let count = 0;

        for (let acc of this._accounts) {
            if (acc.usage && acc.usage.seven_day_sonnet &&
                acc.usage.seven_day_sonnet.utilization !== null) {
                totalSonnet += acc.usage.seven_day_sonnet.utilization;
                count++;
            }
        }

        let avg = count > 0 ? Math.round(totalSonnet / count) : 0;
        this.set_applet_label(avg + "%");

        let color;
        if (avg >= 90) color = this._theme.panelErr;
        else if (avg >= 70) color = this._theme.panelWarn;
        else color = this._theme.panelOk;

        if (this._applet_label) {
            this._applet_label.set_style("color: " + color + "; font-weight: bold;");
        }

        let status = avg >= 90 ? "HIGH" : (avg >= 70 ? "MEDIUM" : "OK");
        this.set_applet_tooltip("Claude Switcher\nAvg Sonnet: " + avg + "% (" + status + ")");
    }

    // ── Dynamic tray icon ───────────────────────────────────────────

    _updatePanelIcon() {
        let activeIndex = this._currentAccountIndex !== null ? this._currentAccountIndex : -1;
        let numAccounts = this._accounts.length;

        // Determine worst usage state across all accounts
        let worstStatus = "ok";
        for (let acc of this._accounts) {
            if (!acc.usage) continue;
            for (let key of ["five_hour", "seven_day", "seven_day_sonnet"]) {
                let w = acc.usage[key];
                if (!w || w.utilization === null) continue;
                if (w.utilization >= 90) { worstStatus = "limit"; break; }
                if (w.utilization >= 70 && worstStatus !== "limit") worstStatus = "warning";
            }
            if (worstStatus === "limit") break;
        }

        let svg = this._generateIconSvg(activeIndex, worstStatus, numAccounts);

        try {
            // Alternate filenames to bust Cinnamon's icon cache
            this._iconFlip = !this._iconFlip;
            let path = this._iconPath + (this._iconFlip ? ".a.svg" : ".b.svg");
            GLib.file_set_contents(path, svg);
            this.set_applet_icon_path(path);
        } catch (e) {
            global.logError("c2switcher: icon render error: " + e.message);
        }
    }

    _generateIconSvg(activeIndex, worstStatus, accountCount) {
        const BG       = "#26215C";
        const ACTIVE   = "#7F77DD";
        const INACTIVE = "#534AB7";
        const DIM      = "#3C3489";
        const BRIGHT   = "#EEEDFE";
        const DIM_FG   = "#AFA9EC";

        const DOT_COLORS = { ok: "#639922", warning: "#BA7517", limit: "#E24B4A" };
        let dotColor = DOT_COLORS[worstStatus] || DOT_COLORS.ok;

        let numRows = Math.min(Math.max(accountCount, 0), 3);

        // Row geometry from the spec SVG (y, height, circleY, circleR)
        let defs = [
            { y: 32,  h: 56, cy: 60,  cr: 16, ly: 52,  lw: 90, lh: 8, sy: 66,  sw: 58, sh: 6 },
            { y: 96,  h: 56, cy: 124, cr: 16, ly: 116, lw: 90, lh: 8, sy: 130, sw: 58, sh: 6 },
            { y: 160, h: 44, cy: 182, cr: 12, ly: 178, lw: 72, lh: 7, sy: 0,   sw: 0,  sh: 0 },
        ];

        let rows = "";
        for (let i = 0; i < numRows; i++) {
            let d = defs[i];
            let isAct = (i === activeIndex);
            let rowFill = isAct ? ACTIVE : (i === 2 ? DIM : INACTIVE);
            let fg = isAct ? BRIGHT : DIM_FG;

            // Row background
            rows += '<rect x="32" y="' + d.y + '" width="192" height="' + d.h + '" rx="12" fill="' + rowFill + '"/>';
            // Avatar circle
            rows += '<circle cx="60" cy="' + d.cy + '" r="' + d.cr + '" fill="' + fg + '"/>';
            // Primary label bar
            rows += '<rect x="86" y="' + d.ly + '" width="' + d.lw + '" height="' + d.lh + '" rx="4" fill="' + fg + '"/>';
            // Sub-label bar (rows 0 and 1 only)
            if (d.sh > 0) {
                let subFill = isAct ? BRIGHT : rowFill;
                let subOp = isAct ? "0.45" : "0.5";
                rows += '<rect x="86" y="' + d.sy + '" width="' + d.sw + '" height="' + d.sh + '" rx="3" fill="' + subFill + '" opacity="' + subOp + '"/>';
            }
            // Active tick (right inner edge)
            if (isAct) {
                let ty = d.y + 8;
                let th = d.h - 16;
                rows += '<rect x="216" y="' + ty + '" width="6" height="' + th + '" rx="3" fill="' + BRIGHT + '" opacity="0.45"/>';
            }
        }

        // Status dot with dark halo
        let dot = '<circle cx="220" cy="220" r="28" fill="' + BG + '"/>';
        dot += '<circle cx="220" cy="220" r="20" fill="' + dotColor + '"/>';

        return '<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 256 256">'
            + '<rect width="256" height="256" rx="56" fill="' + BG + '"/>'
            + rows + dot + '</svg>';
    }

    // ── Usage bar ─────────────────────────────────────────────────────

    _addBar(parent, label, usageKey) {
        let container = new St.BoxLayout({ vertical: true, x_expand: true });

        container.add_actor(new St.Label({ text: label, style_class: "c2s-bar-label" }));

        let maxPossible = this._accounts.length * 100;
        let cumulative = 0;
        let segments = [];

        for (let i = 0; i < this._accounts.length; i++) {
            let acc = this._accounts[i];
            let usage = 0;
            if (acc.usage && acc.usage[usageKey] &&
                acc.usage[usageKey].utilization !== null) {
                usage = acc.usage[usageKey].utilization;
            }
            segments.push({
                usage: usage,
                cumX: cumulative,
                color: this._theme.accountColors[i % this._theme.accountColors.length]
            });
            cumulative += usage;
        }

        let pct = maxPossible > 0 ? (cumulative / maxPossible) * 100 : 0;

        let barRow = new St.BoxLayout({ style_class: "c2s-bar-row", x_expand: true });

        let barBg = new St.Widget({
            style_class: "c2s-bar-bg",
            x_expand: true,
            height: 20
        });

        // Add segment widgets now, position them when actual width is known
        let segmentData = [];
        for (let seg of segments) {
            if (seg.usage > 0) {
                let segWidget = new St.Widget({
                    style: "background-color: " + seg.color + ";"
                });
                segWidget.set_height(20);
                segWidget.set_opacity(191);
                barBg.add_child(segWidget);
                segmentData.push({ widget: segWidget, usage: seg.usage, cumX: seg.cumX });
            }
        }

        // Lay out segments proportionally once the bar gets its real width
        let lastWidth = -1;
        barBg.connect("notify::allocation", () => {
            let actualWidth = barBg.get_width();
            if (actualWidth <= 0 || actualWidth === lastWidth) return;
            lastWidth = actualWidth;
            for (let s of segmentData) {
                let w = Math.max(Math.round(actualWidth * s.usage / maxPossible), 0);
                let x = Math.round(actualWidth * s.cumX / maxPossible);
                s.widget.set_size(w, 20);
                s.widget.set_position(x, 0);
            }
        });

        barRow.add(barBg, { expand: true });
        barRow.add_actor(new St.Label({
            text: Math.round(pct) + "%",
            style_class: "c2s-bar-pct"
        }));

        container.add_actor(barRow);
        parent.add_actor(container);
    }

    // ── Legend ─────────────────────────────────────────────────────────

    _addLegend(parent) {
        let legendBox = new St.BoxLayout({ style_class: "c2s-legend" });

        for (let i = 0; i < this._accounts.length; i++) {
            let acc = this._accounts[i];
            let isActive = this._currentAccountIndex !== null &&
                           acc.index === this._currentAccountIndex;

            if (i > 0) {
                legendBox.add_actor(new St.Widget({ width: 14 }));
            }

            let itemBox = new St.BoxLayout();

            let swatch = new St.Widget({
                style: "background-color: " + this._theme.accountColors[i % this._theme.accountColors.length] +
                       "; border-radius: 2px;",
                width: 12, height: 9
            });
            swatch.set_opacity(178);
            itemBox.add_actor(swatch);

            itemBox.add_actor(new St.Widget({ width: 4 }));

            let nameText = acc.nickname || acc.email || ("Account " + acc.index);
            if (isActive) nameText = "▶ " + nameText;

            itemBox.add_actor(new St.Label({
                text: nameText,
                style_class: isActive ? "c2s-legend-text c2s-legend-active" : "c2s-legend-text"
            }));

            legendBox.add_actor(itemBox);
        }

        parent.add_actor(legendBox);
    }

    // ── Account card ──────────────────────────────────────────────────

    _addAccountCard(accountData, idx) {
        let accountIndex = accountData.index !== undefined ? accountData.index : idx;
        let isActive = this._currentAccountIndex !== null &&
                       accountData.index === this._currentAccountIndex;
        let needsReauth = accountData.needs_reauth === true;

        // reactive: false prevents PopupBaseMenuItem from connecting a
        // button-release-event handler that would fire activate() and close
        // the menu whenever any child button's release bubbles up to the item.
        let cardItem = new PopupMenu.PopupBaseMenuItem({ reactive: false });
        let cardClass = isActive ? "c2s-card c2s-card-active" : "c2s-card";
        if (needsReauth) cardClass += " c2s-card-reauth";
        let cardBox = new St.BoxLayout({
            reactive: true,
            style_class: cardClass
        });

        // Active indicator dot
        let dotContainer = new St.BoxLayout({
            vertical: true,
            style: "padding-right: 6px; padding-top: 6px;"
        });
        let dot = new St.Widget({
            style: isActive
                ? "background-color: " + this._theme.activeDot + "; border-radius: 50%; width: 8px; height: 8px;"
                : "background-color: transparent; border-radius: 50%; width: 8px; height: 8px;"
        });
        dotContainer.add_actor(dot);
        cardBox.add_actor(dotContainer);

        // Left: account info
        let infoBox = new St.BoxLayout({ vertical: true, x_expand: true });

        let nameRow = new St.BoxLayout();
        nameRow.add_actor(new St.Label({
            text: "#" + accountIndex,
            style_class: "c2s-card-index"
        }));

        // Nickname label (replaced by entry when editing)
        let nicknameLabel = new St.Label({
            text: accountData.nickname || "No nickname",
            style_class: "c2s-card-name"
        });
        nameRow.add_actor(nicknameLabel);

        // Nickname edit entry (hidden by default)
        let nicknameEntry = new St.Entry({
            text: accountData.nickname || "",
            style_class: "c2s-nickname-entry",
            hint_text: "Enter nickname..."
        });
        nicknameEntry.hide();
        nameRow.add_actor(nicknameEntry);

        // Edit nickname button (pencil icon)
        let editBtn = new St.Button({ style_class: "c2s-btn c2s-edit-btn" });
        editBtn.set_child(new St.Icon({
            icon_name: "document-edit-symbolic",
            icon_size: 12,
            style_class: "c2s-btn-icon"
        }));

        let capturedIndex = accountIndex;
        editBtn.connect("button-press-event", () => {
            nicknameLabel.hide();
            editBtn.hide();
            nicknameEntry.show();
            // Defer grab_key_focus: calling it immediately on a just-shown (unmapped)
            // actor causes Clutter to set key_focus = null, which triggers
            // PopupMenuManager._onKeyFocusChanged to close the menu.
            Mainloop.idle_add(() => {
                nicknameEntry.grab_key_focus();
                let clutterEntry = nicknameEntry.get_clutter_text();
                clutterEntry.set_selection(0, -1);
                return GLib.SOURCE_REMOVE;
            });
            return Clutter.EVENT_STOP;
        });
        nameRow.add_actor(editBtn);

        // Handle Enter/Escape in the entry
        let clutterText = nicknameEntry.get_clutter_text();
        clutterText.connect("key-press-event", (actor, event) => {
            let sym = event.get_key_symbol();
            if (sym === Clutter.KEY_Return || sym === Clutter.KEY_KP_Enter) {
                let newNickname = nicknameEntry.get_text().trim();
                if (newNickname) {
                    this._setNickname(capturedIndex, newNickname);
                }
                nicknameEntry.hide();
                nicknameLabel.show();
                editBtn.show();
                return Clutter.EVENT_STOP;
            } else if (sym === Clutter.KEY_Escape) {
                nicknameEntry.set_text(accountData.nickname || "");
                nicknameEntry.hide();
                nicknameLabel.show();
                editBtn.show();
                return Clutter.EVENT_STOP;
            }
            return Clutter.EVENT_PROPAGATE;
        });

        infoBox.add_actor(nameRow);

        infoBox.add_actor(new St.Label({
            text: accountData.email || "",
            style_class: "c2s-card-email"
        }));

        cardBox.add(infoBox, { expand: true });

        if (needsReauth) {
            // Show re-auth button instead of usage indicators
            let reauthBox = new St.BoxLayout({ vertical: true, style: "padding: 4px 6px;" });
            reauthBox.add_actor(new St.Label({
                text: "Token expired",
                style: "color: #E69A7B; font-size: 10px;"
            }));
            let reauthBtn = new St.Button({ style_class: "c2s-btn c2s-reauth-btn" });
            let reauthBtnBox = new St.BoxLayout();
            reauthBtnBox.add_actor(new St.Icon({
                icon_name: "system-lock-screen-symbolic",
                icon_size: 12,
                style_class: "c2s-btn-icon"
            }));
            reauthBtnBox.add_actor(new St.Label({ text: " Re-auth", style: "font-size: 11px;" }));
            reauthBtn.set_child(reauthBtnBox);
            reauthBtn.connect("button-press-event", () => {
                this._reAuthAccount(accountIndex);
                return Clutter.EVENT_STOP;
            });
            reauthBox.add_actor(reauthBtn);
            cardBox.add_actor(reauthBox);
        } else {
            // Right: usage indicators
            let indicators = new St.BoxLayout({ style_class: "c2s-indicators" });

            indicators.add_actor(this._buildIndicator(
                this._getTimeRemaining(accountData, "five_hour") || "5h",
                this._getUsageValue(accountData, "five_hour"),
                false, false
            ));

            indicators.add_actor(this._buildIndicator(
                this._getTimeRemaining(accountData, "seven_day") || "7d",
                this._getUsageValue(accountData, "seven_day"),
                false, false
            ));

            let sLabel = this._getTimeRemaining(accountData, "seven_day_sonnet");
            indicators.add_actor(this._buildIndicator(
                sLabel ? sLabel + " (S)" : "Sonnet",
                this._getUsageValue(accountData, "seven_day_sonnet"),
                true, false
            ));

            indicators.add_actor(this._buildIndicator(
                "Overuse",
                this._calculateOveruseRate(accountData),
                false, true
            ));

            cardBox.add_actor(indicators);
        }

        // Reorder buttons (up/down arrows)
        let reorderBox = new St.BoxLayout({ vertical: true, style: "padding: 0 2px;" });

        let upBtn = new St.Button({ style_class: "c2s-btn c2s-reorder-btn" });
        upBtn.set_child(new St.Icon({
            icon_name: "go-up-symbolic",
            icon_size: 10,
            style_class: "c2s-btn-icon"
        }));
        upBtn.set_opacity(idx === 0 ? 0 : 255);
        upBtn.set_reactive(idx > 0);
        upBtn.connect("button-press-event", () => {
            this._moveAccount(idx, -1);
            return Clutter.EVENT_STOP;
        });
        reorderBox.add_actor(upBtn);

        let downBtn = new St.Button({ style_class: "c2s-btn c2s-reorder-btn" });
        downBtn.set_child(new St.Icon({
            icon_name: "go-down-symbolic",
            icon_size: 10,
            style_class: "c2s-btn-icon"
        }));
        downBtn.set_opacity(idx === this._accounts.length - 1 ? 0 : 255);
        downBtn.set_reactive(idx < this._accounts.length - 1);
        downBtn.connect("button-press-event", () => {
            this._moveAccount(idx, 1);
            return Clutter.EVENT_STOP;
        });
        reorderBox.add_actor(downBtn);

        cardBox.add_actor(reorderBox);

        // Remove button
        let removeBtn = new St.Button({ style_class: "c2s-btn c2s-remove-btn" });
        removeBtn.set_child(new St.Icon({
            icon_name: "edit-delete-symbolic",
            icon_size: 14,
            style_class: "c2s-btn-icon"
        }));
        removeBtn.connect("button-press-event", () => {
            this._removeAccount(capturedIndex);
            return Clutter.EVENT_STOP;
        });
        cardBox.add_actor(removeBtn);

        cardItem.addActor(cardBox, { expand: true, span: -1 });

        // Click anywhere on the card background to switch accounts.
        // Child buttons (edit, reorder, remove, reauth) return EVENT_STOP on press so
        // they don't bubble here.  The popup stays open — per user preference,
        // clicking inside the applet should never close it.
        // Cards with expired tokens can't be switched to, so suppress the click.
        cardBox.connect("button-press-event", (actor, event) => {
            if (!needsReauth) {
                this._switchToAccount(accountIndex);
            }
            return Clutter.EVENT_STOP;
        });

        let tooltipText = needsReauth
            ? "Re-authentication required\nRefresh token expired or revoked"
            : (isActive ? "Active account\n" + this._getResetTimeText(accountData) : this._getResetTimeText(accountData));
        new Tooltips.Tooltip(cardBox, tooltipText);

        this._section.addMenuItem(cardItem);
    }

    // ── Usage indicator box ───────────────────────────────────────────

    _buildIndicator(label, value, highlight, isRate) {
        let container = new St.BoxLayout({ vertical: true, style_class: "c2s-ind" });

        container.add_actor(new St.Label({
            text: label,
            style_class: "c2s-ind-label"
        }));

        let bgColor, borderColor;
        let t = this._theme;

        if (value === null) {
            bgColor = t.indNull.bg;
            borderColor = t.indNull.border;
        } else if (isRate) {
            if (value >= 120) {
                bgColor = t.indErr.bg;
                borderColor = t.indErr.border;
            } else if (value >= 100) {
                bgColor = t.indWarn.bg;
                borderColor = t.indWarn.border;
            } else {
                bgColor = t.indOk.bg;
                borderColor = t.indOk.border;
            }
        } else {
            if (value >= 90) {
                bgColor = t.indErr.bg;
                borderColor = t.indErr.border;
            } else if (value >= 70) {
                bgColor = t.indWarn.bg;
                borderColor = t.indWarn.border;
            } else {
                bgColor = t.indOk.bg;
                borderColor = t.indOk.border;
            }
        }

        if (highlight) {
            borderColor = t.indHighlight;
        }

        let box = new St.Bin({
            style: "background-color: " + bgColor +
                   "; border: 1px solid " + borderColor +
                   "; border-radius: 3px; padding: 2px 4px;"
        });

        box.set_child(new St.Label({
            text: value !== null ? value + "%" : "\u2014",
            style_class: "c2s-ind-value"
        }));

        container.add_actor(box);
        return container;
    }

    // ── Error / empty states ──────────────────────────────────────────

    _showError() {
        if (this.menu && this.menu.isOpen) {
            this.menu.actor.grab_key_focus();
        }
        this._section.removeAll();
        this.set_applet_label("ERR");

        if (this._applet_label) {
            this._applet_label.set_style("color: " + this._theme.panelErr + "; font-weight: bold;");
        }

        let errorItem = new PopupMenu.PopupBaseMenuItem({ reactive: false });
        let errorBox = new St.BoxLayout({ vertical: true, style_class: "c2s-error-box" });

        errorBox.add_actor(new St.Icon({
            icon_name: "dialog-warning-symbolic",
            icon_size: 48,
            style: "padding-bottom: 8px;"
        }));
        errorBox.add_actor(new St.Label({
            text: "Error Loading Data",
            style_class: "c2s-error-title"
        }));
        errorBox.add_actor(new St.Label({
            text: "No accounts found. Run: c2switcher add",
            style_class: "c2s-error-hint"
        }));

        errorItem.addActor(errorBox, { expand: true, span: -1 });
        this._section.addMenuItem(errorItem);
    }

    // ── Account switching ─────────────────────────────────────────────

    _reAuthAccount(index) {
        try {
            // Spawn login without --nickname so the existing nickname is preserved
            Util.spawn_async([this._c2switcherCmd, "login"], () => {
                this._lastKnownRefreshToken = this._readCurrentRefreshToken();
                this._refreshData();
            });
        } catch (e) {
            global.logError("c2switcher: re-auth error: " + e.message);
        }
    }

    _switchToOptimal() {
        // Live recheck at click time — only block if actively mid-request
        if (this._isClaudeProcessing()) {
            this._sessionActive = true;
            this._updateOptimalButton();
            return;
        }

        try {
            Util.spawn_async([this._c2switcherCmd, "optimal", "--json"], (output) => {
                this._lastKnownRefreshToken = this._readCurrentRefreshToken();
                this._refreshData();
            });
        } catch (e) {
            global.logError("c2switcher: optimal switch error: " + e.message);
        }
    }

    _switchToAccount(index) {
        // Live recheck at click time — only block if actively mid-request
        // (data flowing on API connection), same as the star button.
        // Switching between prompts while Claude is open and idle is allowed.
        if (this._isClaudeProcessing()) {
            this._sessionActive = true;
            this._updateOptimalButton();
            return;
        }
        try {
            Util.spawn_async([this._c2switcherCmd, "switch", String(index)], () => {
                // Update so the file monitor doesn't mistake this switch for a new login
                this._lastKnownRefreshToken = this._readCurrentRefreshToken();
                this._refreshData();
            });
        } catch (e) {
            global.logError("c2switcher: switch error: " + e.message);
        }
    }

    _setNickname(index, nickname) {
        try {
            Util.spawn_async([this._c2switcherCmd, "nickname", "--json", String(index), nickname], () => {
                this._refreshData();
            });
        } catch (e) {
            global.logError("c2switcher: nickname error: " + e.message);
        }
    }

    _removeAccount(index) {
        try {
            Util.spawn_async([this._c2switcherCmd, "remove", "--yes", "--json", String(index)], (output) => {
                // Update our cached refresh token since credentials may have been cleared
                this._lastKnownRefreshToken = this._readCurrentRefreshToken();
                this._refreshData();
            });
        } catch (e) {
            global.logError("c2switcher: remove error: " + e.message);
        }
    }

    _moveAccount(arrayIdx, direction) {
        let newIdx = arrayIdx + direction;
        if (newIdx < 0 || newIdx >= this._accounts.length) return;

        // Build new order: swap arrayIdx and newIdx, pass emails as stable identifiers
        let ordered = this._accounts.slice();
        let tmp = ordered[arrayIdx];
        ordered[arrayIdx] = ordered[newIdx];
        ordered[newIdx] = tmp;

        let args = [this._c2switcherCmd, "reorder", "--json"];
        for (let acc of ordered) {
            args.push(acc.email);
        }

        try {
            Util.spawn_async(args, () => {
                this._refreshData();
            });
        } catch (e) {
            global.logError("c2switcher: reorder error: " + e.message);
        }
    }

    // ── Data helpers ──────────────────────────────────────────────────

    _getUsageValue(data, key) {
        if (!data.usage || !data.usage[key]) return null;
        return data.usage[key].utilization;
    }

    _getTimeRemaining(data, key) {
        if (!data.usage || !data.usage[key] || !data.usage[key].resets_at) return "";

        let remaining = new Date(data.usage[key].resets_at) - new Date();
        if (remaining <= 0) return "soon";

        let hours = remaining / 3600000;
        if (hours >= 24) return Math.round(hours / 24) + "d";
        return Math.round(hours) + "h";
    }

    _calculateOveruseRate(data) {
        if (!data.usage) return null;

        let sevenDay = data.usage.seven_day;
        let sonnet = data.usage.seven_day_sonnet;
        if (!sevenDay && !sonnet) return null;

        let now = Date.now();
        let weekMs = 7 * 24 * 3600000;
        // Require at least 10% of the window to have elapsed (~17h for a 7-day
        // window) before calculating overuse.  Before that point the rate is
        // meaningless — dividing by a tiny elapsed fraction turns any small
        // utilisation into a huge percentage (e.g. a new account shows 400%+).
        let minElapsed = weekMs * 0.10;
        let worst = 0;

        for (let w of [sonnet, sevenDay]) {
            if (w && w.utilization !== null && w.resets_at) {
                let remaining = new Date(w.resets_at).getTime() - now;
                if (remaining > 0) {
                    let elapsed = weekMs - remaining;
                    if (elapsed < minElapsed) continue;
                    let expected = (elapsed / weekMs) * 100;
                    worst = Math.max(worst, (w.utilization / expected) * 100);
                }
            }
        }

        return worst > 0 ? Math.round(worst) : null;
    }

    _getResetTimeText(data) {
        if (!data.usage) return "No usage data";

        let lines = [];

        function fmt(ms) {
            let d = Math.floor(ms / 86400000);
            let h = Math.floor((ms % 86400000) / 3600000);
            let m = Math.floor((ms % 3600000) / 60000);
            if (d > 0) return d + "d " + h + "h " + m + "m";
            if (h > 0) return h + "h " + m + "m";
            return m + "m";
        }

        let sonnet = data.usage.seven_day_sonnet;
        if (sonnet && sonnet.resets_at) {
            let r = new Date(sonnet.resets_at) - new Date();
            lines.push(r > 0
                ? "Sonnet resets in " + fmt(r)
                : "Sonnet: resetting soon...");
        }

        let overall = data.usage.seven_day;
        if (overall && overall.resets_at) {
            let r = new Date(overall.resets_at) - new Date();
            lines.push(r > 0
                ? "Overall resets in " + fmt(r)
                : "Overall: resetting soon...");
        }

        return lines.length > 0 ? lines.join("\n") : "No reset info";
    }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new C2SwitcherApplet(metadata, orientation, panelHeight, instanceId);
}
