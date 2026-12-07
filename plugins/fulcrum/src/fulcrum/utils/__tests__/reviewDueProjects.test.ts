import {describe, expect, it} from "vitest";
import type {ProjectHealthSummary} from "../dashboardProjectHealth";
import {bucketReviewDueProjects, workWeekEndIso} from "../reviewDueProjects";

const s = (name: string, nextReview?: string) =>
	({project: {name, nextReview}}) as unknown as ProjectHealthSummary;

describe("workWeekEndIso", () => {
	it("is the Friday of the current week on weekdays", () => {
		expect(workWeekEndIso(new Date(2026, 11, 7))).toBe("2026-12-11"); // Mon
		expect(workWeekEndIso(new Date(2026, 11, 11))).toBe("2026-12-11"); // Fri
	});
	it("rolls to the coming Friday from a weekend", () => {
		expect(workWeekEndIso(new Date(2026, 11, 12))).toBe("2026-12-18"); // Sat
		expect(workWeekEndIso(new Date(2026, 11, 13))).toBe("2026-12-18"); // Sun
	});
});

describe("bucketReviewDueProjects", () => {
	const list = [
		s("Late", "2026-12-01"),
		s("Today", "2026-12-07"),
		s("Friday", "2026-12-11"),
		s("Next week", "2026-12-14"),
		s("No date"),
		s("Bad date", "soon"),
	];
	const out = bucketReviewDueProjects(list, "2026-12-07", "2026-12-11");
	it("puts past dates in overdue and today..Friday in this week", () => {
		expect(out.overdue.map((x) => x.project.name)).toEqual(["Late"]);
		expect(out.thisWeek.map((x) => x.project.name)).toEqual(["Today", "Friday"]);
	});
});
