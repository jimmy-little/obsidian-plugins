import {describe, expect, it, vi} from "vitest";

vi.mock("obsidian", () => ({
	TFile: class TFile {
		path = "";
		basename = "";
	},
	Notice: class {},
	FuzzySuggestModal: class {},
	Modal: class {},
	Platform: {isDesktopApp: true},
	setIcon: () => undefined,
}));

import {DEFAULT_SETTINGS} from "../../settingsDefaults";
import type {IndexedProject} from "../../types";
import type {DaybookReminder, DaybookReminderList} from "../../../daybook/reminders";
import {toKanbanReminderCards} from "../../../daybook/kanbanReminders";
import {buildKanbanBoard, NO_PROJECT, reminderStatusColumnId} from "../buildBoard";
import {kanbanCellKey} from "../types";
import type {App} from "obsidian";
import type {IndexSnapshot} from "../../types";
import {planReminderDrop} from "../reminderDrop";
import type {KanbanReminderCard} from "../types";

const settings = {...DEFAULT_SETTINGS, taskStatuses: "OPEN, IN PROGRESS, DONE, BLOCKED", taskDoneStatuses: "DONE"};
const statuses = ["OPEN", "IN PROGRESS", "DONE", "BLOCKED"];
const done = new Set(["done"]);

function rem(over: Partial<DaybookReminder> = {}): DaybookReminder {
	return {
		uuid: "R1", list_uuid: "L1", list: "Work", group_uuid: null, section_uuid: null, section: null, parent_uuid: null,
		title: "t", notes: null, url: null, tags: [], priority: null, flagged: false, urgent: false, completed: false,
		completed_at: null, due_at: null, due_date: null, all_day: true, recurrence: null, position: null,
		modified_at: null, domain: "personal", project: null, reminders_url: "x", ...over,
	};
}

const project = {name: "Alpha", file: {path: "P/Alpha.md"}, areaFiles: []} as unknown as IndexedProject;
const list: DaybookReminderList = {
	uuid: "L1", kind: "list", group_uuid: null, title: "Work", color: null, symbol: null, open_count: 1,
	sections: [{uuid: "S-IP", title: "In Progress", position: 0}],
};

function card(over: Partial<DaybookReminder> = {}): KanbanReminderCard {
	return {kind: "reminder", id: "r:R1", reminder: rem(over), project, subtaskCount: 0};
}

function plan(c: KanbanReminderCard, dimension: "status" | "project" | "date" | "area", to: string, label = to, extra = {}) {
	return planReminderDrop({
		card: c, dimension, toColumnId: to, toColumnLabel: label, settings, list,
		toProject: null, toProjectListId: null, ...extra,
	});
}

describe("reminderStatusColumnId", () => {
	it("puts a reminder in the column named like its section", () => {
		expect(reminderStatusColumnId("In Progress", statuses, done)).toBe("in progress");
		expect(reminderStatusColumnId(" blocked ", statuses, done)).toBe("blocked");
	});

	it("uses the first open status without a matching section", () => {
		expect(reminderStatusColumnId(null, statuses, done)).toBe("open");
		expect(reminderStatusColumnId("Groceries", statuses, done)).toBe("open");
	});

	it("never places an open reminder in a done column, even in a section called Done", () => {
		expect(reminderStatusColumnId("Done", statuses, done)).toBe("open");
	});
});

describe("planReminderDrop: status columns are sections", () => {
	it("completes on a done column", () => {
		expect(plan(card(), "status", "done")).toEqual({kind: "complete"});
	});

	it("uses an existing section by uuid, matched case-insensitively", () => {
		expect(plan(card(), "status", "in progress", "In Progress")).toEqual({kind: "section", target: {sectionId: "S-IP"}});
	});

	it("creates a section named after the column when the list has none", () => {
		expect(plan(card(), "status", "blocked", "Blocked")).toEqual({kind: "section", target: {newSection: "Blocked"}});
	});

	it("takes it out of its section on the first column", () => {
		expect(plan(card({section: "In Progress"}), "status", "open", "Open")).toEqual({kind: "section", target: null});
	});

	it("does nothing when it's already there", () => {
		expect(plan(card({section: "In Progress"}), "status", "in progress")).toEqual({kind: "none"});
	});
});

describe("planReminderDrop: other dimensions", () => {
	it("moves to the target project's list", () => {
		const other = {name: "Beta", file: {path: "P/Beta.md"}} as unknown as IndexedProject;
		expect(plan(card(), "project", "P/Beta.md", "Beta", {toProject: other, toProjectListId: "L2"})).toEqual({kind: "move-list", listId: "L2"});
	});

	it("refuses projects without a list, and No project", () => {
		const other = {name: "Beta", file: {path: "P/Beta.md"}} as unknown as IndexedProject;
		expect(plan(card(), "project", "P/Beta.md", "Beta", {toProject: other}).kind).toBe("refuse");
		expect(plan(card(), "project", NO_PROJECT).kind).toBe("refuse");
	});

	it("sets or clears the due date by bucket", () => {
		expect(plan(card(), "date", "unscheduled")).toEqual({kind: "due", due: null});
		const p = plan(card(), "date", "next_week");
		expect(p.kind).toBe("due");
		expect((p as {due: string}).due).toMatch(/^\d{4}-\d{2}-\d{2}$/);
	});

	it("refuses area moves", () => {
		expect(plan(card(), "area", "A/Work.md").kind).toBe("refuse");
	});
});

describe("toKanbanReminderCards", () => {
	it("keeps open top-level reminders and counts their open subtasks", () => {
		const rows = [
			rem({uuid: "P"}),
			rem({uuid: "C1", parent_uuid: "P"}),
			rem({uuid: "C2", parent_uuid: "P", completed: true}),
			rem({uuid: "X", completed: true}),
		];
		const cards = toKanbanReminderCards(rows, new Map([["L1", project]]));
		expect(cards.map((c) => [c.reminder.uuid, c.subtaskCount, c.project?.name])).toEqual([["P", 1, "Alpha"]]);
	});
});

describe("buildKanbanBoard with reminders", () => {
	it("places reminders in their section's status column on a task board", () => {
		const s = {...settings, kanbanView: "tasks" as const, kanbanColumnBy: "status" as const, kanbanSwimlaneBy: "none" as const};
		const snapshot = {areas: [], projects: [], tasks: []} as unknown as IndexSnapshot;
		const board = buildKanbanBoard({} as App, s, snapshot, [], [], [
			card({uuid: "A", section: "In Progress"}),
			{...card({uuid: "B"}), id: "r:B"},
		]);
		const ids = (col: string) => (board.cells.get(kanbanCellKey("__all__", col)) ?? []).map((c) => c.id);
		expect(ids("in progress")).toEqual(["r:R1"]);
		expect(ids("open")).toEqual(["r:B"]);
	});
});
