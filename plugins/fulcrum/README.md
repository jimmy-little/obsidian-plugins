# Fulcrum

Project management views for Obsidian (Project Manager shell, timeline, tasks, reviews).

## Tasks (Fulcrum-native)

Fulcrum indexes **task notes** (YAML frontmatter compatible with [TaskNotes](https://tasknotes.dev/)) and **inline checkbox** tasks tagged in your vault (e.g. `#Tasks`).

- **Create task notes** from project pages without the TaskNotes plugin — Fulcrum writes TaskNotes-compatible frontmatter.
- **Right-click any task card** for status, priority, due/scheduled, reminders, recurrence, project, note actions, and subtasks.
- **Recurring tasks** use RFC 5545 RRULE in frontmatter (`recurrence`, `complete_instances`, `recurrence_anchor`).
- **Inline tasks** with your configured include tag appear in Fulcrum with distinct card styling.

## Apple Reminders

Reminders stay in **Apple Reminders**. Fulcrum no longer copies them into task notes. [Fulcrum Bridge](../fulcrum-bridge/README.md) mirrors every list, section, tag and subtask into Daybook (via remctl), and `fulcrum-reminders` blocks read that mirror, so they work on every device where Daybook is reachable.

### Setup

1. Build and run [`plugins/fulcrum-bridge`](../fulcrum-bridge/README.md) (`./build.sh`, then `./install-daemon.sh`), and set up `daybook.json` for the mirror.
2. Enable Daybook under **Settings → Fulcrum → Integrations** (server URL and a token with reminders read scope).
3. Optional, for checkboxes and convert actions on the Mac: turn on **Use Fulcrum Bridge** under **Apple Reminders**.
4. On a project: **Set Reminders list…** to link it to a list.

### Query blocks

````markdown
```fulcrum-reminders
project: this
due: today
tags include: #do-this
flagged: true
completed: all
```
````

Keys: `list`, `project` (`this` = the current note's project), `section`, `due`, `tags include`, `flagged`, `completed` (`false` by default, `true` or `all`), `limit`. A single-list block groups rows by section; subtasks nest under their parent. Titles open the reminder in Reminders. On a Mac with the bridge, checkboxes complete or reopen the reminder and trigger an immediate mirror sync. Elsewhere they are read-only. The footer shows how old the mirror is and warns when it is stale.

### Convert to Reminder

Right-click an inline task or task note and choose **Convert to Reminder**. This creates the reminder in the project's linked list (or the inbox list) and marks the vault task done. Task notes are archived.

### Calendar overlay

When calendar IDs are set in settings, Fulcrum calendar shows external events from the bridge (read-only, dashed style).

### Migrating from remctl / Conduit

Optional cleanup (command palette):

- **Clean up leftover remctl numeric ids** — removes numeric `appleReminderId` values that cannot look up EventKit items (UUID join ids are kept)
- **Clean up Conduit metadata in Reminders** — strips `obsidian://` links from reminder notes in project-linked lists

## URL schemes (Obsidian URI)

Use the [Obsidian URI](https://docs.obsidian.md/Advanced+topics/Using+obsidian+URI) format where the **host** is the plugin id (`fulcrum`). Query parameters carry `screen`, `route`, `projectPath`, `focalDate`, etc. Do **not** use `action=open` in the query—that targets the core “open” action, not Fulcrum.

- With several vaults open, Obsidian uses the **focused** vault unless you launch via `obsidian://open?vault=VAULT_NAME&…`.

**Pattern:** `obsidian://fulcrum?screen=<name>&…`

| Conceptual route | Query |
|------------------|--------|
| `/fulcrum/dashboard` | `screen=dashboard` |
| `/fulcrum/tasks` | `screen=tasks` |
| `/fulcrum/kanban` | `screen=kanban` |
| `/fulcrum/calendar` | `screen=calendar` |
| `/fulcrum/time` | `screen=time` or `screen=time-tracked` |
| `/fulcrum/timeline` | `screen=timeline` — optional `focalDate=YYYY-MM-DD` |
| `/fulcrum/project` | `screen=project&projectPath=<vault-path-encoded>` |
| `/fulcrum/classic` | `screen=classic` (standalone dashboard leaf) |

**Alternate:** `route=%2Ffulcrum%2Fdashboard` (URL-encoded `/fulcrum/dashboard`) instead of `screen`.

Full examples are listed in **Settings → Fulcrum → URL schemes**.
