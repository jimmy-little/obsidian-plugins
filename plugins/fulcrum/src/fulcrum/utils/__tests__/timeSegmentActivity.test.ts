import {describe, expect, it, vi} from "vitest";

vi.mock("obsidian", () => ({normalizePath: (p: string) => p, TFolder: class {}, requestUrl: vi.fn()}));
import {buildActivityRowModels, buildAggregatedActivityRows, type TimeSegmentActivity} from "../projectActivity";
import type {ProjectRollup} from "../../types";

const rollup = {
	project: {file: {path: "Projects/Alpha.md"}, name: "Alpha"},
	tasks: [],
	meetings: [],
	atomicNotes: [],
	accentColorCss: "red",
} as unknown as ProjectRollup;

const now = Date.now();
const segs: TimeSegmentActivity[] = [
	{id: "a", key: "Projects/Alpha.md", title: "Design review prep", startMs: now - 3 * 3600_000, endMs: now - 2 * 3600_000},
	{id: "b", key: "Projects/Alpha.md", title: "Alpha", startMs: now - 600_000, endMs: null},
];
const fmt = (m: number) => `${m}m`;

describe("time segments in activity feeds", () => {
	it("adds a row per segment to the project feed, newest first, opening the editor", () => {
		const open = vi.fn();
		const rows = buildActivityRowModels(rollup, [], {
			projectPath: "Projects/Alpha.md",
			doneTask: new Set(),
			openPath: () => undefined,
			openTask: () => undefined,
			formatTracked: fmt,
			timeSegments: segs,
			openTimeSegment: open,
		});
		expect(rows.map((r) => [r.kind, r.title])).toEqual([
			["time", "Alpha"],
			["time", "Design review prep"],
		]);
		expect(rows[0]!.chips.find((c) => c.kind === "tracked")!.label).toBe("running");
		expect(rows[1]!.chips.find((c) => c.kind === "tracked")!.label).toBe("60m");
		rows[1]!.open();
		expect(open).toHaveBeenCalledWith(segs[0]);
	});

	it("adds segments to the global feed with the project chip, honoring the lookback", () => {
		const old: TimeSegmentActivity = {id: "c", key: "x.md", title: "Old", startMs: now - 40 * 86400_000, endMs: now - 40 * 86400_000 + 60_000};
		const rows = buildAggregatedActivityRows([{rollup, logEntries: [], timeSegments: [...segs, old]}], {
			doneTask: new Set(),
			openPath: () => undefined,
			openTask: () => undefined,
			openProject: () => undefined,
			formatTracked: fmt,
			lastNDaysMs: 7 * 86400_000,
		});
		expect(rows.map((r) => r.title)).toEqual(["Alpha", "Design review prep"]);
		expect(rows[0]!.chips[0]).toEqual({kind: "project", label: "+Alpha"});
		expect(rows[0]!.projectName).toBe("Alpha");
	});
});
