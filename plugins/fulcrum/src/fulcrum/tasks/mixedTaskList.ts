/**
 * One list of tasks and Apple Reminders for a project's Tasks tab: reminders are sorted with the same key as
 * tasks (due, name or project) and interleaved with them, subtasks staying under their parent. Pure.
 */
import type {DaybookReminder} from "../../daybook/reminders";
import {nestSubtasks} from "../../daybook/reminders";
import type {ProjectSidebarSortDir, TaskSidebarSortBy} from "../settingsDefaults";
import type {IndexedTask} from "../types";

export type MixedListItem =
	| {kind: "task"; key: string; task: IndexedTask}
	| {kind: "reminder"; key: string; reminder: DaybookReminder; depth: number; subtaskCount: number};

const NO_DATE = "9999-99-99";

const cmpText = (a: string, b: string): number => a.localeCompare(b, undefined, {sensitivity: "base"});

const taskDue = (t: IndexedTask): string => t.dueDate?.slice(0, 10) ?? t.scheduledDate?.slice(0, 10) ?? NO_DATE;
const taskProject = (t: IndexedTask): string => (t.projectFile?.basename.replace(/\.md$/i, "") ?? "￿").toLowerCase();

/** Sort-key view of a top-level item. */
interface Key {
	due: string;
	title: string;
	project: string;
}

function keyOf(item: MixedListItem, reminderProject: string): Key {
	if (item.kind === "task") return {due: taskDue(item.task), title: item.task.title, project: taskProject(item.task)};
	return {due: item.reminder.due_date?.slice(0, 10) ?? NO_DATE, title: item.reminder.title, project: reminderProject};
}

function compare(a: Key, b: Key, sortBy: TaskSidebarSortBy, dir: number): number {
	let c: number;
	switch (sortBy) {
		case "due":
			c = a.due.localeCompare(b.due) || cmpText(a.title, b.title);
			break;
		case "project":
			c = a.project.localeCompare(b.project) || cmpText(a.title, b.title);
			break;
		case "name":
		default:
			c = cmpText(a.title, b.title);
	}
	return c * dir;
}

export const taskItem = (task: IndexedTask): MixedListItem => ({
	kind: "task",
	key: `task:${task.file.path}:${task.line ?? ""}:${task.title}`,
	task,
});

/**
 * `tasks` must already be sorted by `sortBy`/`sortDir` (as TaskListPanel does). Reminders are sorted the same
 * way and merged in; on a tie the task comes first.
 */
export function mergeTasksAndReminders(
	tasks: IndexedTask[],
	reminders: DaybookReminder[],
	sortBy: TaskSidebarSortBy,
	sortDir: ProjectSidebarSortDir,
	/** Lower-case project name the reminders belong to (for sorting by project). */
	reminderProject = "",
): MixedListItem[] {
	const dir = sortDir === "asc" ? 1 : -1;
	const taskItems = tasks.map(taskItem);
	if (reminders.length === 0) return taskItems;

	const childCount = new Map<string, number>();
	for (const r of reminders) if (r.parent_uuid) childCount.set(r.parent_uuid, (childCount.get(r.parent_uuid) ?? 0) + 1);
	const nested = nestSubtasks(reminders);
	const children = new Map<string, MixedListItem[]>();
	const tops: MixedListItem[] = [];
	let lastTop: string | null = null;
	for (const {row, depth} of nested) {
		const item: MixedListItem = {
			kind: "reminder",
			key: `reminder:${row.uuid}`,
			reminder: row,
			depth,
			subtaskCount: childCount.get(row.uuid) ?? 0,
		};
		if (depth === 0) {
			tops.push(item);
			lastTop = row.uuid;
		} else if (lastTop) {
			const list = children.get(lastTop) ?? [];
			list.push(item);
			children.set(lastTop, list);
		}
	}
	tops.sort((a, b) => compare(keyOf(a, reminderProject), keyOf(b, reminderProject), sortBy, dir));

	const out: MixedListItem[] = [];
	let i = 0;
	let j = 0;
	const pushReminder = (r: MixedListItem): void => {
		out.push(r);
		if (r.kind === "reminder") out.push(...(children.get(r.reminder.uuid) ?? []));
	};
	while (i < taskItems.length && j < tops.length) {
		const c = compare(keyOf(taskItems[i]!, reminderProject), keyOf(tops[j]!, reminderProject), sortBy, dir);
		if (c <= 0) out.push(taskItems[i++]!);
		else pushReminder(tops[j++]!);
	}
	while (i < taskItems.length) out.push(taskItems[i++]!);
	while (j < tops.length) pushReminder(tops[j++]!);
	return out;
}
