import {beforeEach, describe, expect, it} from "vitest";
import {applyReminderOverlay, clearReminderOverlay, markReminderCompleted, OVERLAY_TTL_MS} from "../reminderOverlay";
import type {DaybookReminder} from "../reminders";

const row = (uuid: string, completed = false) => ({uuid, completed, title: uuid} as DaybookReminder);

beforeEach(() => clearReminderOverlay());

describe("applyReminderOverlay", () => {
	it("passes rows through untouched when nothing is pending", () => {
		const rows = [row("a")];
		expect(applyReminderOverlay(rows)).toBe(rows);
	});
	it("hides a just-completed reminder from an open read while the server is stale", () => {
		markReminderCompleted("a", true, 1000);
		expect(applyReminderOverlay([row("a"), row("b")], "open", 2000).map((r) => r.uuid)).toEqual(["b"]);
		// still stale on the next read
		expect(applyReminderOverlay([row("a")], "open", 3000)).toEqual([]);
	});
	it("shows it as completed in an all read", () => {
		markReminderCompleted("a", true, 1000);
		expect(applyReminderOverlay([row("a")], "all", 2000)[0]!.completed).toBe(true);
	});
	it("forgets the change once the server agrees", () => {
		markReminderCompleted("a", true, 1000);
		expect(applyReminderOverlay([row("a", true)], "all", 2000)[0]!.completed).toBe(true);
		// later the user reopens it elsewhere: server state wins, no stale overlay
		expect(applyReminderOverlay([row("a", false)], "open", 3000)[0]!.completed).toBe(false);
	});
	it("a pending reopen keeps the card open in an all read and out of a completed read", () => {
		markReminderCompleted("a", false, 1000);
		expect(applyReminderOverlay([row("a", true)], "all", 2000)[0]!.completed).toBe(false);
		expect(applyReminderOverlay([row("a", true)], "completed", 2500)).toEqual([]);
	});
	it("expires after the time limit", () => {
		markReminderCompleted("a", true, 1000);
		expect(applyReminderOverlay([row("a")], "open", 1000 + OVERLAY_TTL_MS + 1)).toHaveLength(1);
	});
});
