import {describe, expect, it, vi} from "vitest";

vi.mock("obsidian", () => ({
	Notice: class {},
	TFile: class {},
	TFolder: class {},
	requestUrl: vi.fn(),
	normalizePath: (p: string) => p,
}));

import {reminderDue, reminderTaskNoteOptions} from "../reminderToTaskNote";
import type {DaybookReminder} from "../reminders";

const base: DaybookReminder = {
	uuid: "A1", list_uuid: "L1", list: "Work", group_uuid: null, section_uuid: null, section: null, parent_uuid: null,
	title: "Write the plan", notes: null, url: null, tags: [], priority: null, flagged: false, urgent: false,
	completed: false, completed_at: null, due_at: null, due_date: null, all_day: true, recurrence: null,
	position: null, modified_at: null, domain: "work", project: null, reminders_url: "x-apple-reminderkit://REMCDReminder/A1",
};
const input = (over: Partial<DaybookReminder> = {}, subtasks: DaybookReminder[] = []) => ({
	reminder: {...base, ...over},
	subtasks,
	projectLink: "[[Taxonomy]]",
	statuses: ["OPEN", "IN PROGRESS", "DONE", "BLOCKED"],
	doneStatuses: ["DONE"],
	today: "2026-12-06",
});

describe("reminderTaskNoteOptions", () => {
	it("maps title, project, tags and the first open status", () => {
		const o = reminderTaskNoteOptions(input({tags: ["jira"]}));
		expect(o).toMatchObject({title: "Write the plan", status: "OPEN", projectLinks: ["[[Taxonomy]]"], tags: ["jira"], dueDate: null});
		expect(o.priority).toBeUndefined();
	});

	it("keeps a section that names an open status, never a done one", () => {
		expect(reminderTaskNoteOptions(input({section: "in progress"})).status).toBe("IN PROGRESS");
		expect(reminderTaskNoteOptions(input({section: "Done"})).status).toBe("OPEN");
		expect(reminderTaskNoteOptions(input({section: "Someday"})).status).toBe("OPEN");
	});

	it("priority, else high when flagged", () => {
		expect(reminderTaskNoteOptions(input({priority: "low", flagged: true})).priority).toBe("low");
		expect(reminderTaskNoteOptions(input({flagged: true})).priority).toBe("high");
	});

	it("puts notes, link and subtasks as a checklist in the body", () => {
		const body = reminderTaskNoteOptions(
			input({notes: "Context here", url: "https://example.com/x"}, [
				{...base, uuid: "S1", parent_uuid: "A1", title: "First", completed: true},
				{...base, uuid: "S2", parent_uuid: "A1", title: "Second"},
			]),
		).bodyContent!;
		expect(body).toContain("Context here");
		expect(body).toContain("Link: https://example.com/x");
		expect(body).toContain("- [x] First\n- [ ] Second");
		expect(body).toContain("Converted from Apple Reminders (Work) on 2026-12-06");
	});
});

describe("reminderDue", () => {
	it("date for all-day, local date and time for timed", () => {
		expect(reminderDue({due_date: "2026-12-07", due_at: null, all_day: true})).toBe("2026-12-07");
		const at = new Date(2026, 11, 7, 9, 30).toISOString();
		expect(reminderDue({due_date: "2026-12-07", due_at: at, all_day: false})).toBe("2026-12-07T09:30");
		expect(reminderDue({due_date: null, due_at: null, all_day: true})).toBeNull();
	});
});
