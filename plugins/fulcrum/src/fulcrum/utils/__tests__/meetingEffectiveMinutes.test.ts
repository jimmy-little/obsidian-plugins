import {afterEach, describe, expect, it} from "vitest";
import type {TimeEntry} from "../../../timer/types";
import {meetingEffectiveMinutes, meetingTimerMinutes} from "../meetingEffectiveMinutes";
import {setTimerEntryProvider} from "../timerEntries";

const MIN = 60_000;
const entry = (start: number, end: number | null, duration = end == null ? 0 : end - start): TimeEntry =>
	({id: `e${start}`, startTime: start, endTime: end, duration, label: "", tags: []}) as unknown as TimeEntry;

const meeting = (over: Record<string, unknown> = {}) => ({
	file: {path: "Meetings/standup.md"},
	date: "2026-12-07T09:00:00",
	endTime: "2026-12-07T09:30:00",
	duration: undefined as number | undefined,
	totalMinutesTracked: undefined as number | undefined,
	...over,
});

afterEach(() => setTimerEntryProvider(null));

describe("meetingEffectiveMinutes with Daybook timers", () => {
	it("defaults to the scheduled duration when no timer was run", () => {
		setTimerEntryProvider(() => []);
		expect(meetingEffectiveMinutes(meeting({duration: 45}))).toBe(45);
		expect(meetingEffectiveMinutes(meeting())).toBe(30); // from start/end
	});

	it("timer entries override the schedule outright (no merging)", () => {
		setTimerEntryProvider((p) => (p === "Meetings/standup.md" ? [entry(0, 10 * MIN)] : []));
		expect(meetingEffectiveMinutes(meeting({duration: 60}))).toBe(10);
	});

	it("sums several entries on the same meeting", () => {
		setTimerEntryProvider(() => [entry(0, 10 * MIN), entry(20 * MIN, 35 * MIN)]);
		expect(meetingEffectiveMinutes(meeting({duration: 60}))).toBe(25);
	});

	it("counts a running timer's elapsed time", () => {
		const now = 100 * MIN;
		setTimerEntryProvider(() => [entry(90 * MIN, null)]);
		expect(meetingTimerMinutes({file: {path: "x.md"}}, now)).toBe(10);
	});

	it("ignores entries on other notes, and falls back to frontmatter without a provider", () => {
		setTimerEntryProvider((p) => (p === "other.md" ? [entry(0, 5 * MIN)] : []));
		expect(meetingEffectiveMinutes(meeting({duration: 60}))).toBe(60);
		setTimerEntryProvider(null);
		expect(meetingEffectiveMinutes(meeting({duration: 60, totalMinutesTracked: 20}))).toBe(20);
	});
});
