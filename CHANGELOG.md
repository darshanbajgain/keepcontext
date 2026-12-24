# Changelog

All notable changes to KeepContext. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions follow [Semantic Versioning](https://semver.org/): **MAJOR** for breaking changes (API, MCP tools, data), **MINOR** for new features, **PATCH** for fixes. How to cut a release: [CONTRIBUTING.md](CONTRIBUTING.md).

## [Unreleased]

## [1.4.1] - 2026-12-24

### Security

- **Automatic checkpoints:** a long code pasted on its own (like a setup code or a hex token) is now removed too, and so is pasted text. The hub also cleans what it receives, so updating the hub is enough.

### Fixed

- Automatic tasks get a readable name when the message holds a paste.
- Long branch names are no longer taken for secrets.
- Codex in VS Code: setup and `hook.sh status` now say where to approve the hooks (Settings → Hooks). `status` no longer says "has not run yet" when the app only has nothing to save.

## [1.4.0] - 2026-12-24

### Added

- **Automatic checkpoints.** Claude Code, Codex, Copilot, Antigravity, Cursor and Gemini CLI save where the work stands by themselves, through their own hooks: after each turn that changes files, about once a minute during long turns, and when Claude Code hits its usage limit. Another app that opens the same project is told about the unfinished work. A checkpoint the AI writes itself always comes first. Code blocks and anything that looks like a secret are removed on your computer; with GitHub connected, repos the hub doesn't know are skipped. Turn it on, off or check it per project with `~/.config/keepcontext/hook.sh on|off|status`.
- **Connect this computer** (Apps tab): one command finds your coding apps, connects them, adds the "use KeepContext" instruction and turns on automatic checkpoints. No tokens to paste. It keeps connections that already work and your own settings, and `--undo` takes the hooks and the instruction out again. Linux and macOS.

### Fixed

- Antigravity setup writes to `~/.gemini/config/mcp_config.json`, where current versions look. `connect.sh` used the old location, so a new install didn't see the hub.

## [1.3.1] - 2026-12-24

### Fixed

- **Google Doc mirror:** with a lot of context, Google could answer "503: The service is currently unavailable" and the Doc stayed old until something else changed. The hub now writes the text first and the formatting in small steps, tries again by itself after a temporary Google error (after 1, 5 and 15 minutes, then every hour), and shows when the last complete copy was made and when it tries next. A change made while a copy is running is no longer missed.

## [1.3.0] - 2026-12-23

### Added

- **Better search**, in the web UI and for apps (`search_context`): the best match comes first (a title counts more than a passing mention), word forms (payment, payments), accents and short questions work, and if no entry has every word you get the closest ones. Everything the old search found is still found. The index lives in memory, so the database file doesn't change. Node builds without SQLite FTS5 (some older 22.x) keep a basic search; `search` in `/api/status` says which one runs.
- **Archive** button on entries. Instructions offer it instead of Mark done, because apps keep following an instruction until it's archived.

## [1.2.0] - 2026-12-22

### Added

- **Instructions from apps wait for your approval.** Every connected app follows your standing instructions, so an app can now only propose one. New instructions, and changes to approved ones, wait in **Overview → Waiting for your approval**, with the app that sent them and the text before and after. Until you approve, no app sees them and the approved version stays in use. Only the signed-in web UI can approve; app tokens and the admin token can't. Instructions you already have stay approved.

### Changed

- `save_entry` and `update_entry` answer with `pending` or `changeProposed` and a message when an instruction waits for approval. Scripts that add instructions with the admin token need your approval too.

## [1.1.1] - 2026-12-22

### Changed

- ChatGPT setup steps match ChatGPT's current screens: Plugins → Add → **Add custom MCP server** (Server URL, No authentication), then Allow all tools.

### Fixed

- Repos hidden in the Projects tab are left out of the activity log, the work log rows and the recent activity in `get_context` too. They still show when an app asks for that repo by name.

## [1.1.0] - 2026-11-06

### Added

- **Public access, built in:** Settings → Public access gives KeepContext a public HTTPS address so ChatGPT, Claude and Gemini on the web can connect (they can't reach `localhost`). One click starts a free Cloudflare quick tunnel (no account); for a fixed address, paste a Cloudflare Tunnel token and your hostname. The hub checks the address from the internet, uses it in every connection link, starts the tunnel again with the server, and warns when a quick-tunnel address changes. The Docker image now includes `cloudflared` (pinned, checksum-verified). Also settable with `TUNNEL`, `CLOUDFLARE_TUNNEL_TOKEN` and `TUNNEL_HOSTNAME`.
- The Apps tab and the Overview's first steps warn when the hub's address is `localhost`, which web apps can't reach.

### Changed

- The Docker image runs on Node 26 (current LTS); CI tests Node 22, 24 and 26.
- Dependencies and GitHub Actions updated (MCP SDK 1.32.2, checkout and setup-node v7, Docker build actions).

### Fixed

- Tasks: an app that checkpoints without calling `resume_task` now shows as taking over, and a checkpoint commit is kept only if it is a real commit hash (not `HEAD`), so the review diff points at the right code.

## [1.0.1] - 2026-11-04

### Security

- The `repo` parameter of the REST API only accepts repository names (letters, digits, `.`, `-`, `_`), so it can never be echoed back as markup; every response sends `X-Content-Type-Options: nosniff`. Found by CodeQL.
- Connection names are built without a backtracking regular expression.

## [1.0.0] - 2026-11-04

First public version: one self-hosted memory for every AI app, with tasks any app can continue.

### Added

- **One memory for every AI app** over MCP: ideas, notes, decisions, todos, standing instructions and profile facts, with search, tags, pins and private entries.
- **Connections:** one token per app and account, verified attribution (which app created or changed what), rotate and revoke per app, scoped access.
- **Continue anywhere:** tasks with checkpoints, so when one app hits its usage limit another resumes from the last checkpoint and the task's git branch; the first app can review what the others did.
- **GitHub activity** (read-only, optional): repos, commits and pull requests in an activity log, with a work log export.
- **Web UI:** Overview, Context, Tasks, Activity log, Projects, Apps and Repo files tabs; light and dark; mobile.
- **Google Doc mirror** (optional) of your public context for Drive-connected apps.
- **Security:** hashed connection tokens, private entries never over the secret URL, rate limits, read-only GitHub.
- Backup and restore scripts, end-to-end tests against a fake GitHub and a fake Google.
- **First-run setup:** no `.env` needed. Open the hub, enter the setup code from the server log, choose a password and timezone; the admin token is created and shown once. A **Get started** checklist on the Overview.
- **Settings tab:** name, timezone, password, a new admin token, and **Connect GitHub** (opens GitHub with a read-only token pre-filled; paste it back). Values in `.env` still win.
- **Demo mode** (`DEMO=1`): a fictional person with entries from several apps, a handed-off task and GitHub-like activity.
- **Work log CSV** download in the Activity log.
- **Docker image** for amd64 and arm64 on GitHub Container Registry (non-root, health check, clean stop), and a compose file with optional public HTTPS: a Cloudflare quick tunnel (no account) or Tailscale Funnel (fixed address).
- The hub detects its public address from the request when `PUBLIC_URL` isn't set, so snippets in the Apps tab show the tunnel's address.
- Docs: README with screenshots, self-hosting guide (Docker, tunnels, VPS, backups and restore), contributing guide with the release process, security policy.

### Security

- Dependencies updated: body-parser (high) and fast-uri (moderate) advisories fixed.

[Unreleased]: https://github.com/darshanbajgain/keepcontext/compare/v1.4.1...HEAD
[1.4.1]: https://github.com/darshanbajgain/keepcontext/compare/v1.4.0...v1.4.1
[1.4.0]: https://github.com/darshanbajgain/keepcontext/compare/v1.3.1...v1.4.0
[1.3.1]: https://github.com/darshanbajgain/keepcontext/compare/v1.3.0...v1.3.1
[1.3.0]: https://github.com/darshanbajgain/keepcontext/compare/v1.2.0...v1.3.0
[1.2.0]: https://github.com/darshanbajgain/keepcontext/compare/v1.1.1...v1.2.0
[1.1.1]: https://github.com/darshanbajgain/keepcontext/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/darshanbajgain/keepcontext/compare/v1.0.1...v1.1.0
[1.0.1]: https://github.com/darshanbajgain/keepcontext/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/darshanbajgain/keepcontext/releases/tag/v1.0.0
