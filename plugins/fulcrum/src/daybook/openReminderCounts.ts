/**
 * Open Apple Reminders per project (through the project's linked Reminders list), so the sidebar's open-task
 * count includes them. One Daybook read for all lists, refreshed on a timer and whenever a reminder changes
 * here. Subtasks aren't counted separately from their parent.
 */
import {get, writable} from "svelte/store";
import {readProjectListId} from "../conduit/mapping";
import type {FulcrumHost} from "../fulcrum/pluginBridge";
import {reminderRevision} from "../fulcrum/stores";
import type {IndexedProject} from "../fulcrum/types";
import {daybookConnection} from "./connection";
import {DaybookRemindersClient, type DaybookReminder} from "./reminders";

/** Project note path -> open top-level reminders in its linked list. */
export const openReminderCounts = writable<Map<string, number>>(new Map());

/** `listToProject` maps a Reminders list uuid to the path of the project linked to it. */
export function countOpenRemindersByProject(
	rows: readonly DaybookReminder[],
	listToProject: ReadonlyMap<string, string>,
): Map<string, number> {
	const out = new Map<string, number>();
	for (const r of rows) {
		if (r.completed || r.parent_uuid) continue;
		const project = listToProject.get(r.list_uuid);
		if (project) out.set(project, (out.get(project) ?? 0) + 1);
	}
	return out;
}

/** Open and completed top-level reminders (subtasks aren't counted apart from their parent). */
export function countReminderTotals(rows: readonly DaybookReminder[]): {open: number; done: number} {
	let open = 0;
	let done = 0;
	for (const r of rows) {
		if (r.parent_uuid) continue;
		if (r.completed) done++;
		else open++;
	}
	return {open, done};
}

/** Open and completed reminders in a project's linked list, for its stat cards. Zeros when it has none. */
export async function loadProjectReminderTotals(
	plugin: FulcrumHost,
	project: IndexedProject,
): Promise<{open: number; done: number}> {
	const listId = readProjectListId(plugin.app, project, plugin.settings);
	const client = DaybookRemindersClient.fromConnection(daybookConnection(plugin.app, plugin.settings));
	if (!listId || !client) return {open: 0, done: 0};
	return countReminderTotals(await client.reminders({list: [listId], status: "all"}));
}

export async function refreshOpenReminderCounts(plugin: FulcrumHost): Promise<void> {
	const client = DaybookRemindersClient.fromConnection(daybookConnection(plugin.app, plugin.settings));
	if (!client) {
		if (get(openReminderCounts).size > 0) openReminderCounts.set(new Map());
		return;
	}
	const listToProject = new Map<string, string>();
	for (const p of plugin.vaultIndex.getSnapshot().projects) {
		const id = readProjectListId(plugin.app, p, plugin.settings);
		if (id) listToProject.set(id, p.file.path);
	}
	if (listToProject.size === 0) {
		openReminderCounts.set(new Map());
		return;
	}
	try {
		const rows = await client.reminders({status: "open", list: [...listToProject.keys()]});
		openReminderCounts.set(countOpenRemindersByProject(rows, listToProject));
	} catch (e) {
		// Keep the last counts: a failed read shouldn't make the numbers flicker to zero.
		console.warn("Fulcrum: couldn't load reminder counts", e);
	}
}

/** Load now, then every minute and after each reminder change. Returns a function that stops it. */
export function startOpenReminderCounts(plugin: FulcrumHost): () => void {
	void refreshOpenReminderCounts(plugin);
	const timer = window.setInterval(() => void refreshOpenReminderCounts(plugin), 60_000);
	let first = true;
	const unsubscribe = reminderRevision.subscribe(() => {
		if (first) {
			first = false;
			return;
		}
		void refreshOpenReminderCounts(plugin);
	});
	return () => {
		window.clearInterval(timer);
		unsubscribe();
	};
}
