import {describe, expect, it, vi} from "vitest";

vi.mock("obsidian", () => ({requestUrl: vi.fn()}));

import type {DaybookReminder} from "../../../daybook/reminders";
import type {IndexedTask} from "../../types";
import {mergeTasksAndReminders} from "../mixedTaskList";

const task = (title: string, due?: string) =>
	({title, dueDate: due, file: {path: `${title}.md`}, source: "taskNote"} as unknown as IndexedTask);
const rem = (uuid: string, title: string, due: string | null, parent: string | null = null) =>
	({uuid, title, due_date: due, parent_uuid: parent} as unknown as DaybookReminder);

const names = (items: ReturnType<typeof mergeTasksAndReminders>) =>
	items.map((i) => (i.kind === "task" ? `T:${i.task.title}` : `R:${i.reminder.title}`));

describe("mergeTasksAndReminders", () => {
	it("returns just the tasks when there are no reminders", () => {
		expect(names(mergeTasksAndReminders([task("a")], [], "due", "asc"))).toEqual(["T:a"]);
	});

	it("interleaves by due date, breaking ties by title as tasks do among themselves, undated last", () => {
		const tasks = [task("t1", "2026-12-01"), task("t2", "2026-12-08"), task("t3")];
		const rems = [rem("r1", "r1", "2026-12-07"), rem("r2", "r2", "2026-12-08"), rem("r3", "r3", null)];
		expect(names(mergeTasksAndReminders(tasks, rems, "due", "asc"))).toEqual([
			"T:t1",
			"R:r1",
			"R:r2",
			"T:t2",
			"R:r3",
			"T:t3",
		]);
	});

	it("puts the task first when due date and title are identical", () => {
		const out = mergeTasksAndReminders([task("Same", "2026-12-08")], [rem("r", "Same", "2026-12-08")], "due", "asc");
		expect(names(out)).toEqual(["T:Same", "R:Same"]);
	});

	it("sorts by name", () => {
		const out = mergeTasksAndReminders([task("Alpha"), task("Gamma")], [rem("r", "Beta", null)], "name", "asc");
		expect(names(out)).toEqual(["T:Alpha", "R:Beta", "T:Gamma"]);
	});

	it("keeps subtasks under their parent and counts them", () => {
		const rems = [rem("p", "Parent", "2026-12-09"), rem("c", "Child", "2026-12-01", "p")];
		const out = mergeTasksAndReminders([task("t", "2026-12-05")], rems, "due", "asc");
		expect(names(out)).toEqual(["T:t", "R:Parent", "R:Child"]);
		const parent = out[1]!;
		expect(parent.kind === "reminder" && parent.subtaskCount).toBe(1);
		const child = out[2]!;
		expect(child.kind === "reminder" && child.depth).toBe(1);
	});

	it("honours descending order", () => {
		const out = mergeTasksAndReminders([task("t", "2026-12-08")], [rem("r", "r", "2026-12-01")], "due", "desc");
		expect(names(out)).toEqual(["T:t", "R:r"]);
	});
});
