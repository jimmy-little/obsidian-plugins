import {describe, expect, it} from "vitest";
import {projectTrackedMinutesWithTimeEntries, timeSegmentsToCalendarEvents} from "../timeSegmentCalendar";

const at = (d: number, h: number, m = 0) => new Date(2026, 11, d, h, m).getTime();
const range = {startMs: at(7, 0), endMs: at(13, 23, 59)};
const deps = {accentFor: (p: string | null) => (p ? `accent:${p}` : null), open: () => undefined};

describe("timeSegmentsToCalendarEvents", () => {
	it("places a finished entry as a timed block in the project's color", () => {
		const [e, ...rest] = timeSegmentsToCalendarEvents(
			[{id: "a", key: "n.md", title: "Write spec", startMs: at(8, 9, 30), endMs: at(8, 11), projectPath: "P.md"}],
			range,
			deps,
		);
		expect(rest).toEqual([]);
		expect(e).toMatchObject({kind: "logged", dateIso: "2026-12-08", startMinutes: 570, durationMinutes: 90, title: "Write spec", accentCss: "accent:P.md"});
	});

	it("splits an entry across midnight and grows a running one to now", () => {
		const events = timeSegmentsToCalendarEvents(
			[
				{id: "b", key: "n.md", title: "Late", startMs: at(9, 23), endMs: at(10, 1)},
				{id: "c", key: "n.md", title: "Now", startMs: at(11, 10), endMs: null},
			],
			range,
			{...deps, nowMs: at(11, 10, 45)},
		);
		expect(events.map((e) => [e.dateIso, e.startMinutes, e.durationMinutes])).toEqual([
			["2026-12-09", 1380, 60],
			["2026-12-10", 0, 60],
			["2026-12-11", 600, 45],
		]);
		expect(events[0]!.accentCss).toBe("var(--color-green)");
		expect(events[2]!.isActiveTimer).toBe(true);
	});

	it("skips entries outside the range", () => {
		expect(
			timeSegmentsToCalendarEvents([{id: "d", key: "n.md", title: "Old", startMs: at(1, 9), endMs: at(1, 10)}], range, deps),
		).toEqual([]);
	});
});

describe("projectTrackedMinutesWithTimeEntries", () => {
	it("adds entries and drops the frontmatter total of notes that have entries", () => {
		const segs = [
			{id: "1", key: "task.md", title: "t", startMs: at(8, 9), endMs: at(8, 10)},
			{id: "2", key: "task.md", title: "t", startMs: at(8, 11), endMs: at(8, 11, 30)},
			{id: "3", key: "r:ABC", title: "r", startMs: at(8, 12), endMs: null},
		];
		// 200 total: 50 from task.md's frontmatter (replaced), 150 from elsewhere.
		expect(projectTrackedMinutesWithTimeEntries(200, {"task.md": 50, "other.md": 150}, segs, at(8, 12, 15))).toBe(150 + 60 + 30 + 15);
	});
	it("is the plain total with no entries", () => {
		expect(projectTrackedMinutesWithTimeEntries(42, undefined, [])).toBe(42);
	});
});
