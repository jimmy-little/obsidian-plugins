/**
 * Right-click menu for an Apple Reminder: the same idea as the task-note menu (taskContextMenu.ts), limited to
 * what Fulcrum Bridge can write to Reminders — complete, rename, due date, status (= its section), project
 * (= its list), add subtask, delete — plus the timer and conversion to a task note. Priority, flags and alerts
 * aren't writable through the bridge, so they aren't offered.
 */
import {Menu, Modal, Notice, Setting, type App} from "obsidian";
import {readProjectListId} from "../conduit/mapping";
import type {RemindersBridge} from "../conduit/remindersBridge";
import {markReminderCompleted, markSubtaskAdded} from "../daybook/reminderOverlay";
import {daybookConnection} from "../daybook/connection";
import {entryIsForReminder, toggleReminderTimer} from "../daybook/reminderTimer";
import {convertReminderToTaskNote} from "../daybook/reminderToTaskNote";
import {DaybookRemindersClient, type DaybookReminder, type DaybookReminderList} from "../daybook/reminders";
import {TaskFieldDateModal} from "./modals";
import type {FulcrumHost} from "./pluginBridge";
import {normalizeStatusKey} from "./settingsDefaults";
import {
	scheduleNextWeekIso,
	scheduleThisWeekendIso,
	scheduleTodayIso,
	scheduleTomorrowIso,
} from "./taskSchedulePresets";
import type {IndexedProject} from "./types";

export interface ReminderMenuContext {
	host: FulcrumHost;
	reminder: DaybookReminder;
	bridge: RemindersBridge | null;
	/** The project the reminder's list is linked to (owns the tracked time). */
	project: IndexedProject | null;
	/** Called after a change was written and the mirror refreshed, so the view can reload. */
	onChanged: () => void | Promise<void>;
}

function createSubmenu(item: unknown): Menu {
	return (item as {setSubmenu: () => Menu}).setSubmenu();
}

/** Due value as the bridge takes it: a plain date, or a UTC instant for a timed reminder. */
export function reminderDueFromPicker(iso: string): string {
	if (!iso.includes("T")) return iso;
	const d = new Date(iso);
	return Number.isFinite(d.getTime()) ? d.toISOString().replace(/\.\d{3}Z$/, "Z") : iso;
}

class RenameReminderModal extends Modal {
	constructor(
		app: App,
		private readonly current: string,
		private readonly onSubmit: (title: string) => void | Promise<void>,
		private readonly heading = "Rename reminder",
		private readonly buttonText = "Rename",
	) {
		super(app);
	}

	onOpen(): void {
		this.titleEl.setText(this.heading);
		let value = this.current;
		const submit = () => {
			const t = value.trim();
			if (!t || (this.current && t === this.current)) return this.close();
			this.close();
			void this.onSubmit(t);
		};
		new Setting(this.contentEl).addText((t) => {
			t.setValue(value).onChange((v) => (value = v));
			t.inputEl.style.width = "100%";
			t.inputEl.addEventListener("keydown", (e) => {
				if (e.key === "Enter") {
					e.preventDefault();
					submit();
				}
			});
			window.setTimeout(() => t.inputEl.select(), 0);
		});
		new Setting(this.contentEl)
			.addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()))
			.addButton((b) => b.setButtonText(this.buttonText).setCta().onClick(submit));
	}
}

/** The reminder's list sections (its statuses), or none when Daybook can't be reached quickly. */
async function loadSections(host: FulcrumHost, reminder: DaybookReminder): Promise<DaybookReminderList["sections"]> {
	const client = DaybookRemindersClient.fromConnection(daybookConnection(host.app, host.settings));
	if (!client) return [];
	try {
		const lists = await Promise.race([
			client.lists(),
			new Promise<DaybookReminderList[]>((resolve) => window.setTimeout(() => resolve([]), 800)),
		]);
		return lists.find((l) => l.uuid === reminder.list_uuid)?.sections ?? [];
	} catch {
		return [];
	}
}

export function showFulcrumReminderContextMenu(ev: MouseEvent, ctx: ReminderMenuContext): void {
	ev.preventDefault();
	ev.stopPropagation();
	const at = {x: ev.clientX, y: ev.clientY};
	void loadSections(ctx.host, ctx.reminder).then((sections) => buildMenu(ctx, sections).showAtPosition(at));
}

function buildMenu(ctx: ReminderMenuContext, sections: DaybookReminderList["sections"]): Menu {
	const {host, reminder, bridge, project} = ctx;
	const menu = new Menu();

	/** Write through the bridge, push the mirror, then let the view reload. */
	const write = async (what: string, fn: (b: RemindersBridge) => Promise<void>): Promise<void> => {
		if (!bridge) {
			new Notice("Fulcrum Bridge isn't reachable, so Reminders can't be changed from here.");
			return;
		}
		try {
			await fn(bridge);
			await bridge.mirrorSync?.().catch(() => undefined);
			await ctx.onChanged();
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			new Notice(msg.length < 120 ? msg : `Could not ${what}.`);
		}
	};

	if (!reminder.completed) {
		const running = project ? entryIsForReminder(host.timer.findActiveEntryForFile(project.file.path), reminder.title) : false;
		menu.addItem((item) => {
			item.setTitle(running ? "Stop timer" : "Start timer");
			item.setIcon(running ? "square" : "play");
			if (!project) item.setDisabled(true);
			item.onClick(() => {
				if (!project) return;
				void toggleReminderTimer(host, {name: project.name, filePath: project.file.path}, reminder.title).catch((e) =>
					new Notice(e instanceof Error ? e.message : "Could not start the timer."),
				);
			});
		});
	}

	menu.addItem((item) => {
		item.setTitle(reminder.completed ? "Reopen" : "Complete");
		item.setIcon(reminder.completed ? "rotate-ccw" : "check-circle");
		item.onClick(() =>
			void write("update the reminder", async (b) => {
				if (reminder.completed) await b.reopen(reminder.uuid);
				else await b.complete(reminder.uuid);
				markReminderCompleted(reminder.uuid, !reminder.completed);
			}),
		);
	});

	menu.addItem((item) => {
		item.setTitle("Rename…");
		item.setIcon("pencil");
		item.onClick(() =>
			new RenameReminderModal(host.app, reminder.title, (title) =>
				write("rename the reminder", (b) => b.editReminder(reminder.uuid, {title})),
			).open(),
		);
	});

	// Reminders nests one level deep, so only top-level reminders take subtasks.
	if (!reminder.parent_uuid && !reminder.completed) {
		menu.addItem((item) => {
			item.setTitle("Add subtask…");
			item.setIcon("list-plus");
			if (!bridge?.addSubtask) item.setDisabled(true);
			item.onClick(() =>
				new RenameReminderModal(
					host.app,
					"",
					(title) =>
						write("add the subtask", async (b) => {
							await b.addSubtask!(reminder.uuid, title);
							// Daybook lags the Mac by seconds: show it now, then re-read until the server has it.
							markSubtaskAdded(reminder.uuid, title);
							for (const ms of [2500, 6000, 12000]) {
								window.setTimeout(() => void ctx.onChanged(), ms);
							}
						}),
					"New subtask",
					"Add subtask",
				).open(),
			);
		});
	}

	// Status: a reminder's status is the section of its list (see kanban/reminderDrop.ts).
	menu.addItem((item) => {
		item.setTitle("Status");
		item.setIcon("list");
		const sub = createSubmenu(item);
		const current = normalizeStatusKey(reminder.section ?? "");
		if (!sections.length) {
			sub.addItem((row) => row.setTitle("This list has no sections").setDisabled(true));
			return;
		}
		sub.addItem((row) => {
			row.setTitle("(no section)");
			row.setChecked(!reminder.section);
			row.onClick(() => void write("change the status", (b) => b.setSection!(reminder.uuid, null)));
		});
		for (const s of sections) {
			sub.addItem((row) => {
				row.setTitle(s.title);
				row.setChecked(normalizeStatusKey(s.title) === current);
				row.onClick(() => void write("change the status", (b) => b.setSection!(reminder.uuid, {sectionId: s.uuid})));
			});
		}
	});

	// Due date.
	const setDue = (due: string | null) => write("change the due date", (b) => b.editReminder(reminder.uuid, {due}));
	menu.addItem((item) => {
		item.setTitle("Due date");
		item.setIcon("calendar-days");
		const sub = createSubmenu(item);
		const presets: [string, () => string][] = [
			["Today", scheduleTodayIso],
			["Tomorrow", scheduleTomorrowIso],
			["This weekend", () => scheduleThisWeekendIso()],
			["Next week", () => scheduleNextWeekIso(host.settings.calendarFirstDayOfWeek)],
		];
		for (const [title, iso] of presets) {
			sub.addItem((row) => row.setTitle(title).onClick(() => void setDue(iso())));
		}
		sub.addItem((row) =>
			row.setTitle("Set date / time…").onClick(() =>
				new TaskFieldDateModal(host.app, "Due date", reminder.due_date ?? undefined, (iso) =>
					iso ? setDue(reminderDueFromPicker(iso)) : undefined,
				).open(),
			),
		);
		sub.addItem((row) => row.setTitle("Clear").onClick(() => void setDue(null)));
	});

	// Project = the Reminders list linked to it.
	const targets = host.vaultIndex
		.getSnapshot()
		.projects.map((p) => ({p, listId: readProjectListId(host.app, p, host.settings)}))
		.filter((t): t is {p: IndexedProject; listId: string} => !!t.listId);
	if (targets.length) {
		menu.addItem((item) => {
			item.setTitle("Move to project");
			item.setIcon("folder");
			const sub = createSubmenu(item);
			for (const {p, listId} of targets) {
				sub.addItem((row) => {
					row.setTitle(p.name);
					row.setChecked(listId === reminder.list_uuid);
					row.onClick(() => {
						if (listId === reminder.list_uuid) return;
						void write("move the reminder", (b) => b.editReminder(reminder.uuid, {listId}));
					});
				});
			}
		});
	}

	menu.addSeparator();

	menu.addItem((item) => {
		item.setTitle("Convert to task note");
		item.setIcon("file-plus");
		item.onClick(() =>
			void convertReminderToTaskNote(host, reminder, project, bridge)
				.then(() => ctx.onChanged())
				.catch((e) => new Notice(e instanceof Error ? e.message : "Could not convert the reminder.")),
		);
	});

	menu.addItem((item) => {
		item.setTitle("Open in Reminders");
		item.setIcon("external-link");
		item.onClick(() => window.open(reminder.reminders_url));
	});

	if (bridge?.trash) {
		menu.addSeparator();
		menu.addItem((item) => {
			item.setTitle("Delete reminder");
			item.setIcon("trash");
			item.setWarning(true);
			item.onClick(() => {
				if (!window.confirm(`Delete "${reminder.title}"? It goes to Recently Deleted in Reminders.`)) return;
				void write("delete the reminder", (b) => b.trash!(reminder.uuid));
			});
		});
	}

	return menu;
}
