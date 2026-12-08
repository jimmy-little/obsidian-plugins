import {describe, expect, it, vi} from "vitest";

vi.mock("obsidian", () => ({requestUrl: vi.fn(), MarkdownView: class {}, TFile: class {}, Notice: class {}}));

import {countOpenRemindersByProject, countReminderTotals} from "../openReminderCounts";
import type {DaybookReminder} from "../reminders";

const rem = (uuid: string, list: string, extra: Partial<DaybookReminder> = {}) =>
	({uuid, list_uuid: list, completed: false, parent_uuid: null, ...extra}) as DaybookReminder;

describe("countOpenRemindersByProject", () => {
	const lists = new Map([
		["L1", "Projects/Alpha.md"],
		["L2", "Projects/Beta.md"],
	]);

	it("counts open top-level reminders per linked project", () => {
		const rows = [rem("a", "L1"), rem("b", "L1"), rem("c", "L2")];
		expect(countOpenRemindersByProject(rows, lists)).toEqual(
			new Map([
				["Projects/Alpha.md", 2],
				["Projects/Beta.md", 1],
			]),
		);
	});

	it("skips subtasks, completed reminders and lists no project is linked to", () => {
		const rows = [
			rem("a", "L1"),
			rem("sub", "L1", {parent_uuid: "a"}),
			rem("done", "L1", {completed: true}),
			rem("x", "UNLINKED"),
		];
		expect(countOpenRemindersByProject(rows, lists)).toEqual(new Map([["Projects/Alpha.md", 1]]));
	});
});

describe("countReminderTotals", () => {
	it("splits top-level reminders into open and completed, ignoring subtasks", () => {
		const rows = [
			rem("a", "L1"),
			rem("b", "L1"),
			rem("c", "L1", {completed: true}),
			rem("sub", "L1", {parent_uuid: "a"}),
			rem("subdone", "L1", {parent_uuid: "c", completed: true}),
		];
		expect(countReminderTotals(rows)).toEqual({open: 2, done: 1});
	});

	it("is zero for no reminders", () => {
		expect(countReminderTotals([])).toEqual({open: 0, done: 0});
	});
});
