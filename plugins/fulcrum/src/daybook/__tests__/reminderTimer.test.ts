import {describe, expect, it, vi} from "vitest";
import type {TimeEntry} from "../../timer/types";
import {entryIsForReminder, toggleReminderTimer, type ReminderTimerHost} from "../reminderTimer";

const running = (label: string): TimeEntry => ({
	id: "e1",
	label,
	startTime: 1000,
	endTime: null,
	duration: 0,
	isPaused: false,
	tags: [],
});

const project = {name: "Alpha", filePath: "Projects/Alpha.md"};

function fakeHost(active: TimeEntry | null) {
	const calls: string[] = [];
	const host: ReminderTimerHost = {
		timer: {findActiveEntryForFile: () => active},
		startTimerInNote: vi.fn(async (_p, o) => void calls.push(`start:${o?.noteTitle}`)),
		stopTimerInNote: vi.fn(async () => void calls.push("stop")),
		bumpTimerRevision: vi.fn(),
	};
	return {host, calls};
}

describe("entryIsForReminder", () => {
	it("matches a running entry by trimmed label", () => {
		expect(entryIsForReminder(running("Call Sam"), "  Call Sam ")).toBe(true);
	});
	it("rejects another label, a stopped entry, and nothing", () => {
		expect(entryIsForReminder(running("Other"), "Call Sam")).toBe(false);
		expect(entryIsForReminder({...running("Call Sam"), endTime: 2000}, "Call Sam")).toBe(false);
		expect(entryIsForReminder(null, "Call Sam")).toBe(false);
		expect(entryIsForReminder(running(""), "")).toBe(false);
	});
});

describe("toggleReminderTimer", () => {
	it("starts a timer labelled with the reminder when none is running", async () => {
		const {host, calls} = fakeHost(null);
		expect(await toggleReminderTimer(host, project, "Call Sam")).toBe(true);
		expect(calls).toEqual(["start:Call Sam"]);
	});
	it("stops its own running timer and does not restart", async () => {
		const {host, calls} = fakeHost(running("Call Sam"));
		expect(await toggleReminderTimer(host, project, "Call Sam")).toBe(false);
		expect(calls).toEqual(["stop"]);
	});
	it("stops another timer on the project note, then starts this one", async () => {
		const {host, calls} = fakeHost(running("Other thing"));
		expect(await toggleReminderTimer(host, project, "Call Sam")).toBe(true);
		expect(calls).toEqual(["stop", "start:Call Sam"]);
	});
});

import {startLabelledTimer} from "../../timer/labelledTimer";

describe("startLabelledTimer", () => {
	const target = {path: "Projects/Alpha.md", projectName: "Alpha", title: "Email Sam"};
	it("leaves an already-running timer for the same item alone", async () => {
		const {host, calls} = fakeHost(running("Email Sam"));
		await startLabelledTimer(host, target);
		expect(calls).toEqual([]);
	});
	it("replaces a different running timer", async () => {
		const {host, calls} = fakeHost(running("Other"));
		await startLabelledTimer(host, target);
		expect(calls).toEqual(["stop", "start:Email Sam"]);
	});
});
