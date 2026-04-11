const Applet = imports.ui.applet;
const PopupMenu = imports.ui.popupMenu;
const St = imports.gi.St;
const GLib = imports.gi.GLib;
const Mainloop = imports.mainloop;
const Util = imports.misc.util;
const Tooltips = imports.ui.tooltips;

const ACCOUNT_COLORS = [
    "#CC785C", // Warm orange-red
    "#E69A7B", // Light orange
    "#F0AB8A", // Peach
    "#D88A6D", // Medium orange
    "#C47259"  // Dark orange
];

const BAR_WIDTH = 320;
const UPDATE_INTERVAL_SECONDS = 60;

class C2SwitcherApplet extends Applet.TextIconApplet {

    constructor(metadata, orientation, panelHeight, instanceId) {
        super(orientation, panelHeight, instanceId);

        this._metadata = metadata;
        this.set_applet_icon_symbolic_name("utilities-system-monitor");
        this.set_applet_label("...");
        this.set_applet_tooltip("Claude Switcher");

        this.menuManager = new PopupMenu.PopupMenuManager(this);
        this.menu = new Applet.AppletPopupMenu(this, orientation);
        this.menuManager.addMenu(this.menu);

        this._accounts = [];
        this._hasError = false;
        this._c2switcherCmd = this._findCommand();

        this._buildStaticMenu();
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
        this.menu.toggle();
    }

    on_applet_removed_from_panel() {
        if (this._timerId) {
            Mainloop.source_remove(this._timerId);
            this._timerId = null;
        }
    }

    // ── Static menu skeleton ──────────────────────────────────────────

    _buildStaticMenu() {
        this.menu.removeAll();

        // Header row: title + refresh + optimal buttons
        let headerItem = new PopupMenu.PopupBaseMenuItem({ reactive: false });
        let headerBox = new St.BoxLayout({ x_expand: true });

        let title = new St.Label({
            text: "Claude Switcher",
            style_class: "c2s-title"
        });
        headerBox.add_actor(title);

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
        refreshBtn.connect("clicked", () => this._refreshData());
        headerBox.add_actor(refreshBtn);

        // Optimal-switch button
        let optimalBtn = new St.Button({ style_class: "c2s-btn" });
        optimalBtn.set_child(new St.Icon({
            icon_name: "starred-symbolic",
            icon_size: 16,
            style_class: "c2s-btn-icon"
        }));
        optimalBtn.connect("clicked", () => this._switchToOptimal());
        headerBox.add_actor(optimalBtn);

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

    // ── Data fetching ─────────────────────────────────────────────────

    _refreshData() {
        try {
            Util.spawn_async([this._c2switcherCmd, "usage", "--json"], (output) => {
                try {
                    if (output && output.trim()) {
                        this._accounts = JSON.parse(output.trim());
                        this._hasError = false;
                        this._updateUI();
                    } else {
                        this._hasError = true;
                        this._showError();
                    }
                } catch (e) {
                    global.logError("c2switcher: parse error: " + e.message);
                    this._hasError = true;
                    this._showError();
                }
            });
        } catch (e) {
            global.logError("c2switcher: spawn error: " + e.message);
            this._hasError = true;
            this._showError();
        }
    }

    // ── UI rebuild ────────────────────────────────────────────────────

    _updateUI() {
        this._section.removeAll();
        this._updatePanelLabel();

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

        // Color-code the panel label
        let color;
        if (avg >= 90) color = "#CC785C";
        else if (avg >= 70) color = "#E69A7B";
        else color = "#8BC34A";

        if (this._applet_label) {
            this._applet_label.set_style("color: " + color + "; font-weight: bold;");
        }

        let status = avg >= 90 ? "HIGH" : (avg >= 70 ? "MEDIUM" : "OK");
        this.set_applet_tooltip("Claude Switcher\nAvg Sonnet: " + avg + "% (" + status + ")");
    }

    // ── Usage bar ─────────────────────────────────────────────────────

    _addBar(parent, label, usageKey) {
        let container = new St.BoxLayout({ vertical: true });

        // Label
        container.add_actor(new St.Label({ text: label, style_class: "c2s-bar-label" }));

        // Calculate segment data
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
                color: ACCOUNT_COLORS[i % ACCOUNT_COLORS.length]
            });
            cumulative += usage;
        }

        let pct = maxPossible > 0 ? (cumulative / maxPossible) * 100 : 0;

        // Row: bar + percentage label
        let barRow = new St.BoxLayout({ style_class: "c2s-bar-row" });

        // Background container (St.Widget for absolute child positioning)
        let barBg = new St.Widget({ style_class: "c2s-bar-bg" });
        barBg.set_size(BAR_WIDTH, 20);

        // Colored segments
        for (let seg of segments) {
            let w = maxPossible > 0
                ? Math.max(Math.round(BAR_WIDTH * seg.usage / maxPossible), 0)
                : 0;
            let x = maxPossible > 0
                ? Math.round(BAR_WIDTH * seg.cumX / maxPossible)
                : 0;

            if (w > 0) {
                let segWidget = new St.Widget({
                    style: "background-color: " + seg.color + ";"
                });
                segWidget.set_size(w, 20);
                segWidget.set_position(x, 0);
                segWidget.set_opacity(191); // ~75%
                barBg.add_child(segWidget);
            }
        }

        barRow.add_actor(barBg);

        // Percentage text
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

            if (i > 0) {
                legendBox.add_actor(new St.Widget({ width: 14 }));
            }

            let itemBox = new St.BoxLayout();

            let swatch = new St.Widget({
                style: "background-color: " + ACCOUNT_COLORS[i % ACCOUNT_COLORS.length] +
                       "; border-radius: 2px;",
                width: 12, height: 9
            });
            swatch.set_opacity(178); // ~70%
            itemBox.add_actor(swatch);

            itemBox.add_actor(new St.Widget({ width: 4 }));

            itemBox.add_actor(new St.Label({
                text: acc.nickname || acc.email || ("Account " + acc.index),
                style_class: "c2s-legend-text"
            }));

            legendBox.add_actor(itemBox);
        }

        parent.add_actor(legendBox);
    }

    // ── Account card ──────────────────────────────────────────────────

    _addAccountCard(accountData, idx) {
        let cardItem = new PopupMenu.PopupBaseMenuItem({ reactive: true });

        let cardBox = new St.BoxLayout({ style_class: "c2s-card" });

        // Left: account info
        let infoBox = new St.BoxLayout({ vertical: true, x_expand: true });

        let nameRow = new St.BoxLayout();
        nameRow.add_actor(new St.Label({
            text: "#" + (accountData.index !== undefined ? accountData.index : idx),
            style_class: "c2s-card-index"
        }));
        nameRow.add_actor(new St.Label({
            text: accountData.nickname || "No nickname",
            style_class: "c2s-card-name"
        }));
        infoBox.add_actor(nameRow);

        infoBox.add_actor(new St.Label({
            text: accountData.email || "",
            style_class: "c2s-card-email"
        }));

        cardBox.add(infoBox, { expand: true });

        // Right: usage indicators
        let indicators = new St.BoxLayout({ style_class: "c2s-indicators" });

        // 5-hour window
        indicators.add_actor(this._buildIndicator(
            this._getTimeRemaining(accountData, "five_hour") || "5h",
            this._getUsageValue(accountData, "five_hour"),
            false, false
        ));

        // 7-day window
        indicators.add_actor(this._buildIndicator(
            this._getTimeRemaining(accountData, "seven_day") || "7d",
            this._getUsageValue(accountData, "seven_day"),
            false, false
        ));

        // Sonnet window (highlighted)
        let sLabel = this._getTimeRemaining(accountData, "seven_day_sonnet");
        indicators.add_actor(this._buildIndicator(
            sLabel ? sLabel + " (S)" : "Sonnet",
            this._getUsageValue(accountData, "seven_day_sonnet"),
            true, false
        ));

        // Overuse rate
        indicators.add_actor(this._buildIndicator(
            "Overuse",
            this._calculateOveruseRate(accountData),
            false, true
        ));

        cardBox.add_actor(indicators);

        cardItem.addActor(cardBox, { expand: true, span: -1 });

        // Click to switch accounts
        let accountIndex = accountData.index !== undefined ? accountData.index : idx;
        cardItem.connect("activate", () => {
            this._switchToAccount(accountIndex);
        });

        // Tooltip with reset countdown
        let tooltipText = this._getResetTimeText(accountData);
        new Tooltips.Tooltip(cardItem.actor, tooltipText);

        this._section.addMenuItem(cardItem);
    }

    // ── Usage indicator box ───────────────────────────────────────────

    _buildIndicator(label, value, highlight, isRate) {
        let container = new St.BoxLayout({ vertical: true, style_class: "c2s-ind" });

        // Label above
        container.add_actor(new St.Label({
            text: label,
            style_class: "c2s-ind-label"
        }));

        // Colored value box
        let bgColor, borderColor;

        if (value === null) {
            bgColor = "rgba(128,128,128,0.3)";
            borderColor = "rgba(255,255,255,0.2)";
        } else if (isRate) {
            if (value >= 120) {
                bgColor = "rgba(204,76,51,0.2)";
                borderColor = "rgba(204,76,51,0.4)";
            } else if (value >= 100) {
                bgColor = "rgba(230,153,77,0.2)";
                borderColor = "rgba(230,153,77,0.4)";
            } else {
                bgColor = "rgba(102,178,76,0.15)";
                borderColor = "rgba(102,178,76,0.3)";
            }
        } else {
            if (value >= 90) {
                bgColor = "rgba(204,76,51,0.2)";
                borderColor = "rgba(204,76,51,0.4)";
            } else if (value >= 70) {
                bgColor = "rgba(230,153,77,0.2)";
                borderColor = "rgba(230,153,77,0.4)";
            } else {
                bgColor = "rgba(102,178,76,0.15)";
                borderColor = "rgba(102,178,76,0.3)";
            }
        }

        if (highlight) {
            borderColor = "rgba(100,149,237,0.6)";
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
        this._section.removeAll();
        this.set_applet_label("ERR");

        if (this._applet_label) {
            this._applet_label.set_style("color: #CC785C; font-weight: bold;");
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

    _switchToOptimal() {
        try {
            Util.spawn_async([this._c2switcherCmd, "optimal"], () => {
                this._refreshData();
            });
        } catch (e) {
            global.logError("c2switcher: optimal switch error: " + e.message);
        }
    }

    _switchToAccount(index) {
        try {
            Util.spawn_async([this._c2switcherCmd, "switch", String(index)], () => {
                this._refreshData();
            });
        } catch (e) {
            global.logError("c2switcher: switch error: " + e.message);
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
        let worst = 0;

        for (let w of [sonnet, sevenDay]) {
            if (w && w.utilization !== null && w.resets_at) {
                let remaining = new Date(w.resets_at).getTime() - now;
                if (remaining > 0) {
                    let elapsed = weekMs - remaining;
                    let expected = (elapsed / weekMs) * 100;
                    if (expected > 0) {
                        worst = Math.max(worst, (w.utilization / expected) * 100);
                    }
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
