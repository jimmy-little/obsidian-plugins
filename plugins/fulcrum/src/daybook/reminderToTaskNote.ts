/**
 * "Convert to TaskNote": an Apple Reminder that has outgrown Reminders becomes a TaskNote, which owns the
 * task from then on. The note gets the reminder's title, due date, project (from its list), priority,
 * tags, notes, link and subtasks (as a checklist); time tracked on the reminder moves to the note; then
 * the reminder goes to Reminders' Recently Deleted (restorable for 30 days). A recurring reminder is
 * completed instead, so the series moves on rather than disappearing.
 */
import {Notice, requestUrl, TFile} from "obsidian";
import type {RemindersBridge} from "../conduit/remindersBridge";
import {createTaskNoteFile, type CreateTaskNoteOptions} from "../fulcrum/createTaskNote";
import type {FulcrumHost} from "../fulcrum/pluginBridge";
import {parseList, parseTaskStatusChoices} from "../fulcrum/settingsDefaults";
import {openTaskNote} from "../fulcrum/taskNoteActions";
import type {IndexedProject} from "../fulcrum/types";
import {daybookConnection} from "./connection";
import {DaybookRemindersClient, type DaybookReminder} from "./reminders";

export interface ConversionInput {
	reminder: DaybookReminder;
	subtasks: readonly DaybookReminder[];
	/** `[[Project]]` link text, when the reminder's list is linked to a project. */
	projectLink: string | null;
	/** Fulcrum's task statuses (open first) and done statuses. */
	statuses: readonly string[];
	doneStatuses: readonly string[];
	/** Today, for the provenance line (YYYY-MM-DD). */
	today: string;
}

/** Due as TaskNotes store it: the date, plus local time for a timed reminder. */
export function reminderDue(r: Pick<DaybookReminder, "due_date" | "due_at" | "all_day">): string | null {
	if (!r.due_date) return null;
	if (r.all_day || !r.due_at) return r.due_date;
	const d = new Date(r.due_at);
	if (!Number.isFinite(d.getTime())) return r.due_date;
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** The TaskNote fields and body for a reminder (pure, for tests). */
export function reminderTaskNoteOptions(input: ConversionInput): CreateTaskNoteOptions {
	const r = input.reminder;
	const done = new Set(input.doneStatuses.map((s) => s.toLowerCase()));
	const open = input.statuses.filter((s) => !done.has(s.toLowerCase()));
	// Sections stand in for status on the Kanban; keep that if the section names a status.
	const fromSection = r.section ? open.find((s) => s.toLowerCase() === r.section!.trim().toLowerCase()) : undefined;
	const status = fromSection ?? open[0] ?? input.statuses[0] ?? "todo";

	const body: string[] = [];
	if (r.notes?.trim()) body.push(r.notes.trim());
	if (r.url) body.push(`Link: ${r.url}`);
	if (input.subtasks.length) {
		body.push(input.subtasks.map((s) => `- [${s.completed ? "x" : " "}] ${s.title}`).join("\n"));
	}
	body.push(`*Converted from Apple Reminders (${r.list}) on ${input.today}.*`);

	return {
		title: r.title,
		status,
		priority: r.priority ?? (r.flagged ? "high" : undefined),
		dueDate: reminderDue(r),
		projectLinks: input.projectLink ? [input.projectLink] : [],
		tags: [...r.tags],
		bodyContent: body.join("\n\n") + "\n",
	};
}

const todayIso = () => {
	const d = new Date();
	const pad = (n: number) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

/**
 * Do the conversion. The note is made first; the reminder is only removed once it exists. Returns the
 * new note, or null when nothing was created.
 */
export async function convertReminderToTaskNote(
	host: FulcrumHost,
	r: DaybookReminder,
	project: IndexedProject | null,
	bridge: RemindersBridge | null,
): Promise<TFile | null> {
	const conn = daybookConnection(host.app, host.settings);
	const client = DaybookRemindersClient.fromConnection(conn);
	let subtasks: DaybookReminder[] = [];
	if (client) {
		try {
			subtasks = (await client.reminders({list: [r.list_uuid], status: "all"})).filter((s) => s.parent_uuid === r.uuid);
		} catch (e) {
			console.warn("Fulcrum: couldn't load the reminder's subtasks", e);
		}
	}

	const projectLink = project
		? `[[${host.app.metadataCache.fileToLinktext(project.file, "", true) || project.file.basename}]]`
		: null;
	const opts = reminderTaskNoteOptions({
		reminder: r,
		subtasks,
		projectLink,
		statuses: parseTaskStatusChoices(host.settings),
		doneStatuses: parseList(host.settings.taskDoneStatuses),
		today: todayIso(),
	});
	const file = await createTaskNoteFile(host.app, host.settings, opts);
	if (!file) return null;

	const problems: string[] = [];

	// Time on the reminder now belongs to the note (a running timer keeps running, on the note).
	if (conn) {
		try {
			const res = await requestUrl({
				url: `${conn.url}/v1/time-entries/reassign`,
				method: "POST",
				headers: {Authorization: `Bearer ${conn.token}`, "Content-Type": "application/json"},
				body: JSON.stringify({reminder_uuid: r.uuid, note_path: file.path, project_path: project?.file.path ?? null}),
				throw: false,
			});
			if (res.status >= 400) problems.push("its tracked time stayed on the reminder");
			else await host.timer.daybook?.refreshAll();
		} catch {
			problems.push("its tracked time stayed on the reminder (Daybook unreachable)");
		}
	}

	if (bridge) {
		try {
			if (r.recurrence) await bridge.complete(r.uuid);
			else if (bridge.trash) await bridge.trash(r.uuid);
			else problems.push("the reminder is still in Reminders");
			await bridge.mirrorSync?.().catch(() => undefined);
		} catch (e) {
			problems.push(`the reminder is still in Reminders (${e instanceof Error ? e.message : String(e)})`);
		}
	} else {
		problems.push("the reminder is still in Reminders (Fulcrum Bridge isn't reachable here)");
	}

	await host.vaultIndex.rebuild();
	openTaskNote(host.app, {
		file,
		title: opts.title,
		status: opts.status ?? "",
		projectFile: project?.file ?? null,
		areaFile: null,
		tags: opts.tags ?? [],
		createdAtMs: file.stat.ctime,
		source: "taskNote",
		trackedMinutes: 0,
	});
	const what = r.recurrence ? "completed this occurrence" : "moved the reminder to Recently Deleted";
	new Notice(
		problems.length
			? `Created [[${file.basename}]], but ${problems.join("; ")}.`
			: `Created [[${file.basename}]] and ${what}.`,
		problems.length ? 10000 : 5000,
	);
	return file;
}
