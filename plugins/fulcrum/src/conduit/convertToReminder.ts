import type {App} from "obsidian";
import {Notice, TFile} from "obsidian";
import type {FulcrumSettings} from "../fulcrum/settingsDefaults";
import {parseList} from "../fulcrum/settingsDefaults";
import type {IndexedProject, IndexedTask} from "../fulcrum/types";
import {applyTaskStatusChange} from "../fulcrum/kanban/taskFieldUpdate";
import type {FulcrumHost} from "../fulcrum/pluginBridge";
import {
	inlineTaskPlainTitle,
	isInlineTaskLineChecked,
	parseCheckboxLineTitle,
	parseInlineTags,
	parseObsidianTasksEmojiDates,
} from "../fulcrum/utils/inlineTasks";
import {moveTaskNoteFile} from "../fulcrum/taskNoteActions";
import {readProjectListId, writeProjectListId} from "./mapping";
import {
	applyListColorForProject,
	ensureInboxList,
	indexLists,
	resolveListForTask,
} from "./projectListSync";
import {taskIsRecurring} from "../fulcrum/recurrence/recurrenceComplete";
import {readTimerEntriesFromFm} from "../fulcrum/utils/timerEntries";
import type {CreateReminderOptions, ReminderListRow} from "./types";
import type {RemindersBridge} from "./remindersBridge";

function resolveIndexedProject(
	host: FulcrumHost,
	projectFile: TFile | null,
): IndexedProject | null {
	if (!projectFile) return null;
	return host.vaultIndex.getSnapshot().projects.find((p) => p.file.path === projectFile.path) ?? null;
}

function dueForRemctl(iso: string | null | undefined): string | undefined {
	if (!iso?.trim()) return undefined;
	const d = iso.trim();
	if (/^\d{4}-\d{2}-\d{2}$/.test(d)) return d;
	if (/^\d{4}-\d{2}-\d{2}[T\s]/.test(d)) return d.replace("T", " ").slice(0, 16);
	return d;
}

function resolveArchiveFolder(settings: FulcrumSettings): string {
	const raw = settings.taskNotesArchiveFolder.trim();
	return raw.replace(/\/+$/, "") || "35 Tasks/TaskNotes/Archive";
}

async function ensureFolder(app: App, folderPath: string): Promise<void> {
	if (!folderPath || app.vault.getAbstractFileByPath(folderPath)) return;
	const parts = folderPath.split("/").filter(Boolean);
	let acc = "";
	for (const part of parts) {
		acc = acc ? `${acc}/${part}` : part;
		if (!app.vault.getAbstractFileByPath(acc)) {
			await app.vault.createFolder(acc);
		}
	}
}

export function resolveReminderListRef(
	app: App,
	settings: FulcrumSettings,
	project: IndexedProject | null,
	lists: ReminderListRow[],
): {listId?: string; listName?: string} {
	const listIndex = indexLists(lists);
	if (project) {
		const listId = readProjectListId(app, project, settings);
		if (listId && listIndex.byId.has(listId)) return {listId};
	}
	return resolveListForTask(project, settings, app, listIndex);
}

function tagsForInlineLine(rawLine: string): string[] {
	const titleBare = parseCheckboxLineTitle(rawLine) ?? "";
	return parseInlineTags(titleBare).map((t) => t.replace(/^#/, ""));
}

function tagsForTask(task: IndexedTask): string[] {
	const fromTags = (task.tags ?? []).map((t) => t.replace(/^#/, ""));
	const fromInline = (task.inlineTags ?? []).map((t) => t.replace(/^#/, ""));
	return [...new Set([...fromTags, ...fromInline])].filter(Boolean);
}

async function markInlineConverted(
	app: App,
	task: IndexedTask,
	settings: FulcrumSettings,
): Promise<void> {
	if (task.source !== "inline" || task.line == null) return;
	const doneStatus = parseList(settings.taskDoneStatuses)[0] ?? "done";
	const lines = (await app.vault.read(task.file)).split("\n");
	const raw = lines[task.line] ?? "";
	const title = inlineTaskPlainTitle(raw) || task.title;
	const stamp = new Date().toISOString().slice(0, 10);
	const m = raw.match(/^(\s*[-*+]\s*)\[([^\]]*)\](.*)$/);
	if (m) {
		lines[task.line] = `${m[1]}[x] ${title} → Reminder (${stamp})`;
	} else {
		lines[task.line] = `- [x] ${title} → Reminder (${stamp})`;
	}
	await app.vault.modify(task.file, lines.join("\n"));
	if (!isInlineTaskLineChecked(raw)) {
		await applyTaskStatusChange(app, task, settings, doneStatus);
	}
}

async function readTaskNoteBody(app: App, file: TFile): Promise<string> {
	const content = await app.vault.read(file);
	const fmEnd = content.indexOf("---", 3);
	if (content.startsWith("---") && fmEnd > 0) {
		return content.slice(fmEnd + 3).trim();
	}
	return content.trim();
}

export async function convertInlineTaskToReminder(
	host: FulcrumHost,
	bridge: RemindersBridge,
	task: IndexedTask,
	lists: ReminderListRow[],
): Promise<boolean> {
	if (task.source !== "inline" || task.line == null) {
		new Notice("Only inline tasks can be converted to Reminders.");
		return false;
	}
	const content = await host.app.vault.read(task.file);
	const rawLine = content.split("\n")[task.line] ?? "";
	const title = inlineTaskPlainTitle(rawLine) || task.title;
	if (!title.trim()) {
		new Notice("Enter a task title before converting.");
		return false;
	}

	const listRef = resolveReminderListRef(
		host.app,
		host.settings,
		resolveIndexedProject(host, task.projectFile),
		lists,
	);
	if (!listRef.listId && !listRef.listName) {
		new Notice("No Reminders list configured. Set a project list or inbox list in settings.");
		return false;
	}

	const titleBare = parseCheckboxLineTitle(rawLine) ?? "";
	const {dueDate, scheduledDate} = parseObsidianTasksEmojiDates(titleBare);
	const due = dueForRemctl(dueDate ?? scheduledDate ?? task.dueDate ?? task.scheduledDate);
	const tags = tagsForInlineLine(rawLine);

	const opts: CreateReminderOptions = {
		title: title.trim(),
		...listRef,
		due: due ?? null,
		tags: tags.length > 0 ? tags : undefined,
	};

	try {
		await bridge.create(opts);
		await markInlineConverted(host.app, task, host.settings);
		await host.refreshIndex();
		new Notice(`Converted to Reminder: ${title}`);
		return true;
	} catch (e) {
		console.error(e);
		const msg = e instanceof Error ? e.message : String(e);
		new Notice(msg.length < 120 ? msg : "Could not create Reminder.");
		return false;
	}
}

/**
 * The Reminders list a task note's reminder should land in: the project's mapped list, else a list named
 * after the project (created, colored and remembered on the project note when missing), else the inbox.
 */
async function ensureListForTaskInner(
	host: FulcrumHost,
	bridge: RemindersBridge,
	project: IndexedProject | null,
	lists: ReminderListRow[],
): Promise<{listId: string; created: boolean} | {listName: string}> {
	const mapped = resolveReminderListRef(host.app, host.settings, project, lists);
	if (mapped.listId) return {listId: mapped.listId, created: false};

	if (project) {
		const name = project.name.trim() || project.file.basename.replace(/\.md$/i, "");
		const byName = lists.find((l) => l.name.trim().toLowerCase() === name.toLowerCase());
		if (byName) {
			await writeProjectListId(host.app, project, host.settings, byName.id).catch(() => undefined);
			return {listId: byName.id, created: false};
		}
		const id = await bridge.listCreate(name);
		await writeProjectListId(host.app, project, host.settings, id).catch(() => undefined);
		await applyListColorForProject(bridge, project, id, host.settings);
		return {listId: id, created: true};
	}

	const index = await ensureInboxList(bridge, host.settings, indexLists(lists));
	const inbox = resolveListForTask(null, host.settings, host.app, index);
	return inbox.listId ? {listId: inbox.listId, created: false} : {listName: inbox.listName ?? "Fulcrum Inbox"};
}

/** Resolves/creates the list, then (best effort) files it under a Reminders group named for the project's area. */
async function ensureListForTask(
	host: FulcrumHost,
	bridge: RemindersBridge,
	project: IndexedProject | null,
	lists: ReminderListRow[],
): Promise<{listId: string; created: boolean} | {listName: string}> {
	const ref = await ensureListForTaskInner(host, bridge, project, lists);
	const area = project?.areaName?.trim() || project?.areaFiles[0]?.basename.replace(/\.md$/i, "") || "";
	if (area && bridge.ensureListInGroup && "listId" in ref) {
		const listName =
			lists.find((l) => l.id === ref.listId)?.name ??
			project?.name.trim() ??
			"";
		if (listName) {
			try {
				await bridge.ensureListInGroup(area, listName);
			} catch (e) {
				// Needs the Bridge's remctl (or a rebuilt Bridge); the conversion itself doesn't depend on it.
				console.warn("Fulcrum: could not file list under area group", e);
			}
		}
	}
	return ref;
}

/** True when the note has any time entries (Daybook or frontmatter): those belong to the note, keep it. */
function taskNoteHasTimeEntries(host: FulcrumHost, task: IndexedTask): boolean {
	const fm = host.app.metadataCache.getFileCache(task.file)?.frontmatter as
		| Record<string, unknown>
		| undefined;
	return readTimerEntriesFromFm(fm, host.settings.timer, task.file.path).length > 0;
}

/** Re-read the created reminder and check it says what we meant before the note is touched. */
async function verifyCreatedReminder(
	bridge: RemindersBridge,
	id: string,
	expected: {title: string; due: string | undefined; listId?: string; hasNotes: boolean},
): Promise<string | null> {
	let rem;
	try {
		rem = await bridge.get(id);
	} catch (e) {
		return `couldn't read it back (${e instanceof Error ? e.message : String(e)})`;
	}
	if (rem.title.trim() !== expected.title.trim()) return "title doesn't match";
	if (expected.listId && rem.listId && rem.listId !== expected.listId) return "it landed in a different list";
	if (expected.due && (rem.dueDate ?? "").slice(0, 10) !== expected.due.slice(0, 10)) return "due date doesn't match";
	if (expected.hasNotes && !rem.notes?.trim()) return "notes are missing";
	return null;
}

export async function convertTaskNoteToReminder(
	host: FulcrumHost,
	bridge: RemindersBridge,
	task: IndexedTask,
	lists: ReminderListRow[],
): Promise<boolean> {
	if (task.source !== "taskNote") {
		new Notice("Only task notes can use this action.");
		return false;
	}
	const recurring = taskIsRecurring(task);

	try {
		const listRef = await ensureListForTask(
			host,
			bridge,
			resolveIndexedProject(host, task.projectFile),
			lists,
		);

		const body = await readTaskNoteBody(host.app, task.file);
		// Due only: "scheduled" is a Fulcrum planning date, not a deadline, so it's deliberately ignored.
		const due = dueForRemctl(task.dueDate);
		const tags = tagsForTask(task);
		const priority = task.priority?.trim();

		let notes = body;
		if (priority) notes = notes ? `${notes}\n\nPriority: ${priority}` : `Priority: ${priority}`;
		notes = notes.trim();

		const title = task.title.trim() || task.file.basename.replace(/\.md$/i, "");
		const opts: CreateReminderOptions = {
			title,
			...("listId" in listRef ? {listId: listRef.listId} : {listName: listRef.listName}),
			due: due ?? null,
			notes: notes || undefined,
			tags: tags.length > 0 ? tags : undefined,
		};

		const id = await bridge.create(opts);
		const problem = await verifyCreatedReminder(bridge, id, {
			title,
			due,
			listId: "listId" in listRef ? listRef.listId : undefined,
			hasNotes: !!notes,
		});
		if (problem) {
			// Leave the note alone: the user can delete the half-right reminder and retry.
			new Notice(`Reminder created, but ${problem}. The task note was kept.`, 10000);
			void bridge.mirrorSync?.().catch(() => undefined);
			return false;
		}

		if (recurring) {
			// The repeat rule isn't carried over, so the note stays as the source of truth.
			new Notice(`Reminder created: ${title}. Warning: the recurrence was NOT carried over, and the task note was left in place for you to deal with.`, 12000);
		} else if (taskNoteHasTimeEntries(host, task)) {
			// Tracked time lives on the note; deleting it would orphan that history.
			const doneStatus = parseList(host.settings.taskDoneStatuses)[0] ?? "done";
			await applyTaskStatusChange(host.app, task, host.settings, doneStatus);
			const archiveFolder = resolveArchiveFolder(host.settings);
			await ensureFolder(host.app, archiveFolder);
			await moveTaskNoteFile(host.app, task, archiveFolder);
			new Notice(`Converted to Reminder: ${title}. The note has tracked time, so it was archived instead of deleted.`, 8000);
		} else {
			// Obsidian's own trash setting applies, so this is recoverable.
			await host.app.fileManager.trashFile(task.file);
			new Notice(`Converted to Reminder: ${title}`);
		}

		void bridge.mirrorSync?.().catch(() => undefined);
		await host.refreshIndex();
		return true;
	} catch (e) {
		console.error(e);
		const msg = e instanceof Error ? e.message : String(e);
		new Notice(msg.length < 120 ? msg : "Could not create Reminder.");
		return false;
	}
}
