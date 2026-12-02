# 🗺️ Roadmap

| | Feature | Priority | Target | Progress |
|:-:|:--|:-:|:-:|:-:|
| ✅ | [Shipped](#-shipped) | — | Oct 2025–Dec 2026 | 9/9 |

<sub>✅ Done · 🔨 In progress · 📋 Planned · 💭 Idea · 🚫 Not planned · Last updated: 2026-12-02</sub>

---

## ✅ Shipped

<details>
<summary>Show completed work</summary>

**December 2026**
- [x] Cover image in the README

**April 2026** · Cinnamon edition
- [x] Cinnamon panel applet with one-click switching, active account indicator and session tracking
- [x] Reorder account priority: up/down arrows on each card (affects load balancer round-robin)
- [x] Re-authentication detection: expired or revoked tokens show a Re-auth button, and switching is blocked until credentials are refreshed
- [x] Dual themes: retro-futurist purple and classic orange, toggled by clicking the title
- [x] Auto-detect new logins from `~/.claude/.credentials.json`
- [x] One-line `setup.sh` install, upgrade and uninstall

**October 2025–February 2026** (upstream)
- [x] c2switcher CLI and KDE Plasma widget: multi-account management, usage tracking, load balancing, session-safe switching, auto-switch on rate limit, usage caching, `c2claude` wrapper
- [x] OAuth endpoints moved to platform.claude.com; wrapper works in fish

</details>
