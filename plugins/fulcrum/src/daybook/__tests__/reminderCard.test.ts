import {describe, expect, it, vi} from "vitest";

vi.mock("obsidian", () => ({Notice: class {}, FuzzySuggestModal: class {}, Modal: class {}, Platform: {isDesktopApp: true}, setIcon: () => undefined}));

import {linkLabel, reminderDueText} from "../reminderCard";
import type {DaybookReminder} from "../reminders";

function rem(over: Partial<DaybookReminder>): DaybookReminder {
	return {
		uuid: "u", list_uuid: "l", list: "L", group_uuid: null, section_uuid: null, section: null, parent_uuid: null,
		title: "t", notes: null, url: null, tags: [], priority: null, flagged: false, urgent: false, completed: false,
		completed_at: null, due_at: null, due_date: null, all_day: true, recurrence: null, position: null,
		modified_at: null, domain: "personal", project: null, reminders_url: "x", ...over,
	};
}

describe("reminderDueText", () => {
	it("is empty without a due date or once completed", () => {
		expect(reminderDueText(rem({})).text).toBe("");
		expect(reminderDueText(rem({due_date: "2020-01-02", completed: true})).text).toBe("");
	});

	it("flags overdue dates like task cards do", () => {
		const d = reminderDueText(rem({due_date: "2020-01-02"}));
		expect(d.kind).toBe("overdue");
		expect(d.text).toContain("(overdue)");
	});

	it("adds the time for timed reminders, before the (overdue) suffix", () => {
		const d = reminderDueText(rem({due_date: "2020-01-02", due_at: "2020-01-02T09:30:00-08:00", all_day: false}));
		expect(d.text).toMatch(/\d{1,2}:30.*\(overdue\)$/);
	});
});

describe("linkLabel", () => {
	it("names Obsidian files and web hosts", () => {
		expect(linkLabel("obsidian://open?vault=V&file=a%2Fb%20c")).toBe("↗ b c");
		expect(linkLabel("https://www.example.com/x")).toBe("↗ example.com");
	});
});
