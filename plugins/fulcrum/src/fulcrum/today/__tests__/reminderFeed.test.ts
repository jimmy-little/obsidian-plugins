import {describe, expect, it, vi} from "vitest";

vi.mock("obsidian", () => ({
	normalizePath: (p: string) => p,
	TFolder: class TFolder {},
	TFile: class TFile {},
}));
import {buildTodayFeed, reminderFeedItem} from "../todayFeed";
import type {DaybookReminder} from "../../../daybook/reminders";

function rem(over: Partial<DaybookReminder> = {}): DaybookReminder {
	return {
		uuid: "R1", list_uuid: "L1", list: "Work", group_uuid: null, section_uuid: null, section: null, parent_uuid: null,
		title: "t", notes: null, url: null, tags: [], priority: null, flagged: false, urgent: false, completed: false,
		completed_at: null, due_at: null, due_date: null, all_day: true, recurrence: null, position: null,
		modified_at: null, domain: "personal", project: null, reminders_url: "x-apple-reminderkit://REMCDReminder/R1", ...over,
	};
}

const day = "2026-12-07";

describe("reminderFeedItem", () => {
	it("places a timed reminder due that day at its local time", () => {
		const local = new Date(2026, 11, 7, 14, 30).toISOString();
		const item = reminderFeedItem(rem({all_day: false, due_date: day, due_at: local}), day);
		expect(item.startMinutes).toBe(14 * 60 + 30);
		expect(item.kind).toBe("reminder");
		expect(item.externalUrl).toContain("REMCDReminder");
	});

	it("keeps all-day and overdue reminders untimed, and marks overdue", () => {
		expect(reminderFeedItem(rem({due_date: day}), day).startMinutes).toBeNull();
		const late = reminderFeedItem(rem({due_date: "2026-12-01"}), day);
		expect(late.overdue).toBe(true);
		expect(late.subtitle).toBe("Work · due 12/01");
		expect(reminderFeedItem(rem({due_date: "2026-12-01", completed: true}), day).overdue).toBe(false);
	});

	it("names the linked project instead of the list", () => {
		expect(reminderFeedItem(rem({due_date: day}), day, {name: "Alpha", path: "P/Alpha.md"}).subtitle).toBe("Alpha");
	});
});

describe("buildTodayFeed with reminders", () => {
	it("puts only reminders due that day on the timeline", () => {
		const sections = buildTodayFeed({
			dateIso: day, meetings: [], notes: [], calendarEvents: [], plannerEvents: [],
			reminders: [
				reminderFeedItem(rem({uuid: "A", title: "today", due_date: day}), day),
				reminderFeedItem(rem({uuid: "B", title: "overdue", due_date: "2026-12-01"}), day),
			],
		});
		const titles = sections.flatMap((s) => s.items.filter((i) => i.kind === "reminder").map((i) => i.title));
		expect(titles).toEqual(["today"]);
		expect(sections[0].key).toBe("allDay");
	});
});
