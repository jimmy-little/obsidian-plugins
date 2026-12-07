import {describe, expect, it} from "vitest";
import type {ProjectHealthSummary} from "../dashboardProjectHealth";
import {
	filterProjectSummaries,
	groupProjectSummaries,
	NO_STATUS_KEY,
	projectStatusOptions,
} from "../dashboardProjectGroups";

function summary(over: {
	name: string;
	status?: string;
	area?: {path: string; name: string};
	nextReview?: string;
	rank?: number;
}): ProjectHealthSummary {
	return {
		project: {
			name: over.name,
			status: over.status ?? "",
			file: {path: `${over.name}.md`},
			areaFiles: over.area ? [{path: over.area.path, basename: over.area.name}] : [],
			areaName: over.area?.name,
			nextReview: over.nextReview,
			rank: over.rank,
		},
	} as unknown as ProjectHealthSummary;
}

const area = (path: string, name: string) => ({file: {path}, name, icon: "🏠"}) as never;

describe("filterProjectSummaries", () => {
	const list = [
		summary({name: "Alpha", status: "Active", area: {path: "a.md", name: "Work"}}),
		summary({name: "Beta", status: "Blocked"}),
		summary({name: "Gamma"}),
	];
	it("filters by status key, including projects with no status", () => {
		expect(filterProjectSummaries(list, {status: "active", query: ""}).map((s) => s.project.name)).toEqual(["Alpha"]);
		expect(filterProjectSummaries(list, {status: NO_STATUS_KEY, query: ""}).map((s) => s.project.name)).toEqual(["Gamma"]);
	});
	it("type-ahead matches project name or area, case-insensitively", () => {
		expect(filterProjectSummaries(list, {status: null, query: "bet"}).length).toBe(1);
		expect(filterProjectSummaries(list, {status: null, query: "WORK"}).map((s) => s.project.name)).toEqual(["Alpha"]);
	});
	it("lists distinct statuses with None last", () => {
		expect(projectStatusOptions(list).map((o) => o.label)).toEqual(["Active", "Blocked", "None"]);
	});
});

describe("groupProjectSummaries", () => {
	const base = {sortBy: "name" as const, sortDir: "asc" as const, areas: [area("w.md", "Work")], statusOrder: ["active", "blocked"]};
	const list = [
		summary({name: "B", status: "blocked", area: {path: "w.md", name: "Work"}}),
		summary({name: "A", status: "active", area: {path: "w.md", name: "Work"}}),
		summary({name: "C", status: "active"}),
	];
	it("groups by area, with unassigned last, sorted within group", () => {
		const g = groupProjectSummaries(list, {...base, groupBy: "area"});
		expect(g.map((x) => x.label)).toEqual(["Work", "Unassigned"]);
		expect(g[0]!.summaries.map((s) => s.project.name)).toEqual(["A", "B"]);
	});
	it("groups by status in configured workflow order", () => {
		const g = groupProjectSummaries(list, {...base, groupBy: "status"});
		expect(g.map((x) => x.label)).toEqual(["Active", "Blocked"]);
	});
	it("returns one unlabeled group for none, honoring sort direction", () => {
		const g = groupProjectSummaries(list, {...base, groupBy: "none", sortDir: "desc"});
		expect(g).toHaveLength(1);
		expect(g[0]!.summaries.map((s) => s.project.name)).toEqual(["C", "B", "A"]);
	});
	it("buckets review dates", () => {
		const day = (n: number) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
		const g = groupProjectSummaries(
			[summary({name: "X", nextReview: day(-2)}), summary({name: "Y", nextReview: day(5)}), summary({name: "Z"})],
			{...base, groupBy: "reviewDue"},
		);
		expect(g.map((x) => x.label)).toEqual(["Review due", "Review upcoming", "No review date"]);
	});
});
