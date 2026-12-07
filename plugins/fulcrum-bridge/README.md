# Fulcrum Bridge

Companion macOS app that exposes Apple **Reminders** and **Calendar** to the Fulcrum Obsidian plugin over a local HTTP API.

Default URL: `http://127.0.0.1:9247`

Configure in **Fulcrum → Settings → Integrations → Calendar integration** (bridge URL) and pick Forecast calendars with the **gear** icon in the Tasks (Forecast) view.

## Install

Requires **Xcode** (not Command Line Tools alone). If `swift build` fails, point `xcode-select` at Xcode:

```bash
sudo xcode-select -s /Applications/Xcode.app/Contents/Developer
```

```bash
cd plugins/fulcrum-bridge
./build.sh
.build/release/FulcrumBridge
```

Or manually:

```bash
cd plugins/fulcrum-bridge
DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer swift build -c release
.build/release/FulcrumBridge
```

Keep the process running while Obsidian is open.

### Menu bar

Fulcrum Bridge shows a **pyramid** icon in the menu bar (no Dock icon). Click it for:

- **Health Check…** — status, calendar count, and Reminders/Calendar authorization
- **Restart Bridge** — stops and restarts the HTTP server on port 9247
- **Kill Bridge** — quits the app (if installed as a LaunchAgent with `KeepAlive`, launchd will start it again shortly)

**Recommended first run** (Calendar permission dialog appears reliably for app bundles):

```bash
cd plugins/fulcrum-bridge
./build.sh
pkill -x FulcrumBridge 2>/dev/null || true   # stop any stale copy on port 9247
open .build/FulcrumBridge.app
```

Approve **Reminders** and **Calendar** when macOS prompts. The app runs headless (no Dock icon).

CLI alternative (Reminders may work; Calendar often stays `notDetermined` without the `.app`):

```bash
.build/release/FulcrumBridge
```

### Permissions

On first launch, macOS prompts for **Reminders** and **Calendar** access. Both are required for full functionality.

**Port 9247 already in use?** Only one bridge can run at a time:

```bash
pkill -x FulcrumBridge
# or: lsof -i :9247
```

**Calendar stuck at `notDetermined`?** Use the app bundle, not the bare binary:

```bash
pkill -x FulcrumBridge 2>/dev/null || true
open .build/FulcrumBridge.app
```

If you denied access:

1. Open **System Settings → Privacy & Security → Reminders** and enable **FulcrumBridge**.
2. Open **System Settings → Privacy & Security → Calendars** and enable **FulcrumBridge**.
3. Restart FulcrumBridge.

**Permission dialog did not appear?** Run the binary from **Terminal.app** (not an embedded IDE terminal). macOS often suppresses TCC prompts from background shells. After rebuilding, you should see:

```
Fulcrum Bridge permissions: reminders=..., calendar=...
```

If calendar stays `notDetermined`, use System Settings manually.

Verify with:

```bash
curl -s http://127.0.0.1:9247/health | python3 -m json.tool
```

Expect `"ok": true` and calendar/reminders authorized in `"authorization"`.

### Run as a daemon (recommended)

After permissions work once via `open .build/FulcrumBridge.app`, install a **LaunchAgent** that starts at login and restarts if the process exits or crashes:

```bash
cd plugins/fulcrum-bridge
./install-daemon.sh
```

This installs `~/Applications/FulcrumBridge.app` and registers `~/Library/LaunchAgents/com.fulcrum.bridge.plist` with `KeepAlive`.

Logs: `~/Library/Logs/FulcrumBridge/stdout.log` and `stderr.log`

```bash
# Restart manually (launchd reopens it; `launchctl kickstart` only restarts the wrapper script)
pkill -x FulcrumBridge

# Stop and remove daemon (keeps app bundle)
./uninstall-daemon.sh

# Stop and remove daemon + app
./uninstall-daemon.sh --purge-app
```

Re-install after code changes: `./install-daemon.sh` (rebuilds and replaces the installed app).

### Signing

`build.sh` signs the app with a long-lived self-signed certificate (`scripts/signing.sh`), kept in its own
keychain in `~/Library/Application Support/FulcrumBridge Signing/`. macOS ties Reminders and Calendar
permission to that certificate rather than to each build, so you approve them once, not after every
rebuild. Keep that folder; a new certificate means approving once more. `scripts/signing.sh info` shows it.

## Fulcrum usage

| Feature | Where |
|---------|--------|
| System calendars in **Forecast** | Tasks view → gear icon → calendar picker (`forecastCalendarIds`) |
| Calendar overlay in **Calendar** view | Settings → Integrations → Reminders bridge → Calendar overlay IDs |
| Reminders live views / convert | Settings → Integrations → Reminders bridge |

Forecast calendar IDs and Calendar view overlay IDs are **independent**.

## API

| Method | Path | Description |
|--------|------|-------------|
| GET | `/health` | `{ ok, status, authorization, calendarCount, remindersRevision }` |
| GET | `/lists` | `{ "lists": [{ "id", "name", "color", "isDefault" }] }` |
| POST | `/lists` | Create list `{ "name", "color" }` → `{ "listId" }` |
| PATCH | `/lists/:id` | Update list color `{ "color": "#RRGGBB" }` |
| GET | `/reminders/revision` | `{ "revision": n }` — increments on `EKEventStoreChanged` |
| GET | `/reminders/:id` | One reminder by EventKit id (404 if missing) |
| POST | `/reminders` | Create reminder (JSON body) → `{ "id" }` |
| POST | `/reminders/:id/complete` | Mark done (404 if missing) |
| POST | `/reminders/:id/reopen` | Mark incomplete (404 if missing) |
| PATCH | `/reminders/:id` | Update title/due/completed/notes/listId (404 if missing) |
| DELETE | `/reminders/:id` | Delete reminder (404 if missing) |
| POST | `/groups/ensure` | `{ "group", "list" }` — create the Reminders group if missing and put the list in it (via remctl) |
| GET | `/calendars` | `{ "calendars": [...] }` |
| GET | `/events?from=&to=&calendarId=` | Calendar events in range |

Reminders IDs are stable EventKit `calendarItemIdentifier` strings. Fulcrum does **not** fall back to remctl.
