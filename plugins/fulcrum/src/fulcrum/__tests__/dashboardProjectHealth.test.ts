import {describe, expect, it, vi} from "vitest";

vi.mock("obsidian", () => ({
	normalizePath: (p: string) => p.replace(/\/+/g, "/").replace(/\/$/, ""),
	TFolder: class TFolder {},
	TFile: class TFile {},
}));

import type {TFile} from "obsidian";
import {
	buildDashboardStatTiles,
	buildProjectHealthSummaries,
	daysSinceLastActivity,
	dueStatusFor,
	isProjectBlocked,
	isProjectQuiet,
	nextActionFor,
	type ProjectHealthInput,
} from "../utils/dashboardProjectHealth";
import type {FulcrumSettings} from "../settingsDefaults";
import type {IndexedProject, IndexedTask, ProjectRollup} from "../types";

function fakeFile(path: string, mtime: number): TFile {
	return {path, basename: path.replace(/\.md$/, ""), stat: {mtime, ctime: mtime, size: 0}} as unknown as TFile;
}

function makeTask(overrides: Partial<IndexedTask> = {}): IndexedTask {
	return {
		file: fakeFile(overrides.file?.path ?? "task.md", 0),
		title: "A task",
		status: "todo",
		projectFile: null,
		areaFile: null,
		tags: [],
		createdAtMs: 0,
		source: "taskNote",
		trackedMinutes: 0,
		...overrides,
	};
}

function makeProject(overrides: Partial<IndexedProject> = {}): IndexedProject {
	return {
		file: fakeFile("Projects/Test.md", 0),
		name: "Test Project",
		status: "active",
		areaFile: null,
		areaFiles: [],
		...overrides,
	};
}

function makeRollup(overrides: Partial<ProjectRollup> = {}): ProjectRollup {
	const project = overrides.project ?? makeProject();
	return {
		project,
		tasks: [],
		projectNoteTasks: [],
		meetings: [],
		atomicNotes: [],
		totalTasks: 0,
		doneTasks: 0,
		openTasks: 0,
		overdueTasks: 0,
		completionRatio: 0,
		nextTasks: [],
		aggregatedTrackedMinutes: 0,
		plannerTrackedMinutes: 0,
		pageMeta: {} as ProjectRollup["pageMeta"],
		bannerImageSrc: null,
		accentColorCss: "#888",
		hasBannerImage: false,
		hasProjectColor: false,
		relatedPeople: [],
		relatedProjects: [],
		relatedProducts: [],
		...overrides,
	};
}

const settings = {
	taskBlockedStatuses: "blocked",
	taskDoneStatuses: "done, cancelled",
} as unknown as FulcrumSettings;

describe("isProjectBlocked", () => {
	it("is blocked when an open task has the configured blocked status", () => {
		const tasks = [makeTask({status: "blocked"})];
		expect(isProjectBlocked(tasks, settings)).toBe(true);
	});

	it("is not blocked when the only blocked-status task is already done", () => {
		const tasks = [makeTask({status: "blocked", completedDate: "2026-01-01"})];
		expect(isProjectBlocked(tasks, settings)).toBe(false);
	});

	it("is not blocked when no task carries the blocked status", () => {
		const tasks = [makeTask({status: "todo"}), makeTask({status: "in-progress"})];
		expect(isProjectBlocked(tasks, settings)).toBe(false);
	});
});

describe("dueStatusFor", () => {
	const todayPlus = (days: number): string => {
		const d = new Date();
		d.setDate(d.getDate() + days);
		return d.toISOString().slice(0, 10);
	};

	it("returns 'none' when there is no end date", () => {
		expect(dueStatusFor(undefined)).toBe("none");
	});

	it("returns 'overdue' for a past end date", () => {
		expect(dueStatusFor(todayPlus(-3))).toBe("overdue");
	});

	it("returns 'dueSoon' within the default 7-day window", () => {
		expect(dueStatusFor(todayPlus(3))).toBe("dueSoon");
	});

	it("returns 'onTrack' beyond the due-soon window", () => {
		expect(dueStatusFor(todayPlus(30))).toBe("onTrack");
	});
});

describe("nextActionFor", () => {
	it("prefers the earliest open task's title", () => {
		const action = nextActionFor([makeTask({title: "Ship the thing"})], "2026-01-01");
		expect(action).toEqual({label: "Ship the thing", kind: "task"});
	});

	it("falls back to the next-review date when there are no open tasks", () => {
		const action = nextActionFor([], "2020-01-01");
		expect(action?.kind).toBe("review");
		expect(action?.label).toContain("overdue");
	});

	it("returns null when there's neither an open task nor a review date", () => {
		expect(nextActionFor([], undefined)).toBeNull();
	});
});

describe("isProjectQuiet", () => {
	it("is quiet at or past the threshold", () => {
		expect(isProjectQuiet(14, 14)).toBe(true);
		expect(isProjectQuiet(20, 14)).toBe(true);
	});

	it("is not quiet below the threshold", () => {
		expect(isProjectQuiet(13, 14)).toBe(false);
	});

	it("is not quiet when there's no activity data at all (shows 'no recent activity' instead)", () => {
		expect(isProjectQuiet(null, 14)).toBe(false);
	});
});

describe("daysSinceLastActivity / buildProjectHealthSummaries", () => {
	const doneTask = new Set(["done", "cancelled"]);

	it("returns null for a project with zero activity rows ever", () => {
		const input: ProjectHealthInput = {rollup: makeRollup(), logEntries: []};
		expect(daysSinceLastActivity(input, doneTask)).toBeNull();
	});

	it("derives days-since from the most recent task mtime, not file mtime of the project note", () => {
		const recentMs = Date.now() - 3 * 86400000;
		const input: ProjectHealthInput = {
			rollup: makeRollup({
				tasks: [makeTask({file: fakeFile("Projects/Test/task.md", recentMs), status: "done", completedDate: "2026-01-01"})],
			}),
			logEntries: [],
		};
		const days = daysSinceLastActivity(input, doneTask);
		expect(days).toBe(3);
	});

	it("flags quiet projects and surfaces the recent-activity blurb in the summary", () => {
		const staleMs = Date.now() - 20 * 86400000;
		const input: ProjectHealthInput = {
			rollup: makeRollup({
				tasks: [
					makeTask({
						file: fakeFile("Projects/Test/task.md", staleMs),
						title: "Old finished task",
						status: "done",
						completedDate: "2020-01-01",
					}),
				],
			}),
			logEntries: [],
		};
		const [summary] = buildProjectHealthSummaries([input], settings);
		expect(summary!.quiet).toBe(true);
		expect(summary!.daysSinceActivity).toBeGreaterThanOrEqual(20);
		expect(summary!.recentActivityBlurb).toBe("Old finished task");
	});
});

describe("buildDashboardStatTiles", () => {
	it("tallies blocked, quiet, due, and review counts from the summaries", () => {
		const blockedInput: ProjectHealthInput = {
			rollup: makeRollup({project: makeProject({name: "Blocked"}), tasks: [makeTask({status: "blocked"})]}),
			logEntries: [],
		};
		const quietInput: ProjectHealthInput = {
			rollup: makeRollup({project: makeProject({name: "Quiet"})}),
			logEntries: [],
		};
		const reviewInput: ProjectHealthInput = {
			rollup: makeRollup({project: makeProject({name: "Needs review", nextReview: "2020-01-01"})}),
			logEntries: [],
		};
		const summaries = buildProjectHealthSummaries([blockedInput, quietInput, reviewInput], settings);
		const tiles = buildDashboardStatTiles(summaries, []);
		expect(tiles.activeCount).toBe(3);
		expect(tiles.blockedCount).toBe(1);
		// None have any activity rows at all, so they're "no recent activity", not "quiet" (see isProjectQuiet).
		expect(tiles.quietCount).toBe(0);
		expect(tiles.needsReviewCount).toBe(1);
		expect(tiles.activityThisWeekCount).toBe(0);
	});
});
