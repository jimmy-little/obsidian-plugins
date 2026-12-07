import {describe, expect, it} from "vitest";
import {reminderDueOnDay, reminderStartMinutes} from "../reminderDrop";

describe("reminderDueOnDay", () => {
	it("sends a plain date for all-day reminders", () => {
		expect(reminderDueOnDay({all_day: true, due_at: null}, "2026-12-10")).toBe("2026-12-10");
	});
	it("keeps the local time of day for timed reminders", () => {
		const due_at = new Date(2026, 11, 7, 14, 30).toISOString();
		const out = reminderDueOnDay({all_day: false, due_at}, "2026-12-10");
		const d = new Date(out);
		expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes()]).toEqual([2026, 11, 10, 14, 30]);
		expect(out).not.toMatch(/\.\d{3}Z$/);
	});
});

describe("reminderStartMinutes", () => {
	it("is null for all-day and minutes for timed", () => {
		expect(reminderStartMinutes({all_day: true, due_at: null})).toBeNull();
		expect(reminderStartMinutes({all_day: false, due_at: new Date(2026, 11, 7, 9, 5).toISOString()})).toBe(545);
	});
});
