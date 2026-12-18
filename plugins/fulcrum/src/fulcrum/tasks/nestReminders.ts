import type {DaybookReminder} from "../../daybook/reminders";
import {reminderStartMinutes} from "./reminderDrop";
import type {TasksViewItem} from "./tasksViewModel";

export type NestedTasksViewItem = {item: TasksViewItem; depth: number};

/**
 * Orders a section's rows so a reminder's subtasks sit right under it, indented. A subtask is nested when its
 * parent is in the same section and either it is in that section too or it has no due date of its own (so it
 * would otherwise appear nowhere). A subtask due on another day stays on that day's section as a plain row.
 */
export function nestReminderItems(items: TasksViewItem[], reminders: DaybookReminder[]): NestedTasksViewItem[] {
	const parentsHere = new Set<string>();
	for (const it of items) if (it.kind === "reminder" && !it.reminder.ghost) parentsHere.add(it.reminder.uuid);

	const children = new Map<string, TasksViewItem[]>();
	const nestedKeys = new Set<string>();
	const add = (parent: string, item: TasksViewItem, uuid: string): void => {
		const list = children.get(parent) ?? [];
		list.push(item);
		children.set(parent, list);
		nestedKeys.add(uuid);
	};

	for (const it of items) {
		if (it.kind !== "reminder") continue;
		const p = it.reminder.parent_uuid;
		if (p && parentsHere.has(p) && !it.reminder.ghost) add(p, it, it.reminder.uuid);
	}
	const inSection = new Set(nestedKeys);
	for (const r of reminders) {
		if (!r.parent_uuid || r.completed || r.due_date || inSection.has(r.uuid) || !parentsHere.has(r.parent_uuid)) continue;
		add(r.parent_uuid, {kind: "reminder", reminder: r, dateIso: "", startMinutes: reminderStartMinutes(r)}, r.uuid);
	}

	const out: NestedTasksViewItem[] = [];
	for (const it of items) {
		if (it.kind === "reminder" && nestedKeys.has(it.reminder.uuid)) continue;
		out.push({item: it, depth: 0});
		if (it.kind === "reminder") {
			for (const c of children.get(it.reminder.uuid) ?? []) out.push({item: c, depth: 1});
		}
	}
	return out;
}
