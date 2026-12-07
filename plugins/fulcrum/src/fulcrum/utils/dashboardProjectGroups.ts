import type {ProjectSidebarSortBy, ProjectSidebarSortDir} from "../settingsDefaults";
import type {IndexedArea} from "../types";
import type {ProjectHealthSummary} from "./dashboardProjectHealth";
import {daysUntilCalendar} from "./dates";
import {sortIndexedProjects} from "./projectListSort";

export type DashboardProjectGroupBy = "area" | "status" | "reviewDue" | "none";

/** Status-filter key for projects with no status. */
export const NO_STATUS_KEY = "__none__";

export type DashboardProjectGroup = {
	key: string;
	label: string;
	icon?: string;
	summaries: ProjectHealthSummary[];
};

function statusKey(s: ProjectHealthSummary): string {
	const st = s.project.status?.trim();
	return st ? st.toLowerCase() : NO_STATUS_KEY;
}

export function titleCaseStatus(status: string): string {
	return status.replace(/\b\w/g, (c) => c.toUpperCase());
}

/** Distinct statuses present (None last), for the status dropdown. */
export function projectStatusOptions(summaries: ProjectHealthSummary[]): {key: string; label: string}[] {
	const seen = new Map<string, string>();
	for (const s of summaries) {
		const k = statusKey(s);
		if (!seen.has(k)) {
			seen.set(k, k === NO_STATUS_KEY ? "None" : titleCaseStatus(s.project.status.trim()));
		}
	}
	return [...seen.entries()]
		.map(([key, label]) => ({key, label}))
		.sort((a, b) =>
			a.key === NO_STATUS_KEY ? 1 : b.key === NO_STATUS_KEY ? -1 : a.label.localeCompare(b.label),
		);
}

function areaNameOf(s: ProjectHealthSummary): string {
	const p = s.project;
	return p.areaName?.trim() || p.areaFiles[0]?.basename.replace(/\.md$/i, "") || "";
}

/** Status key (or null = all) and a case-insensitive substring match on project name or area. */
export function filterProjectSummaries(
	summaries: ProjectHealthSummary[],
	opts: {status: string | null; query: string},
): ProjectHealthSummary[] {
	const q = opts.query.trim().toLowerCase();
	return summaries.filter((s) => {
		if (opts.status && statusKey(s) !== opts.status) return false;
		if (!q) return true;
		return s.project.name.toLowerCase().includes(q) || areaNameOf(s).toLowerCase().includes(q);
	});
}

export function groupProjectSummaries(
	summaries: ProjectHealthSummary[],
	opts: {
		groupBy: DashboardProjectGroupBy;
		sortBy: ProjectSidebarSortBy;
		sortDir: ProjectSidebarSortDir;
		areas: IndexedArea[];
		/** Lower-cased status names in workflow order (settings.projectStatuses). */
		statusOrder: string[];
	},
): DashboardProjectGroup[] {
	const byPath = new Map(summaries.map((s) => [s.project.file.path, s]));
	const sorted = (list: ProjectHealthSummary[]): ProjectHealthSummary[] =>
		sortIndexedProjects(
			list.map((s) => s.project),
			opts.sortBy,
			opts.sortDir,
		).map((p) => byPath.get(p.file.path)!);

	if (opts.groupBy === "none") {
		return summaries.length ? [{key: "all", label: "", summaries: sorted(summaries)}] : [];
	}

	if (opts.groupBy === "status") {
		const map = new Map<string, ProjectHealthSummary[]>();
		for (const s of summaries) {
			const k = s.project.status?.trim().toLowerCase() ?? "";
			map.set(k, [...(map.get(k) ?? []), s]);
		}
		const keys = [...map.keys()].sort((a, b) => {
			const ia = opts.statusOrder.indexOf(a);
			const ib = opts.statusOrder.indexOf(b);
			if (ia === -1 && ib === -1) return a.localeCompare(b);
			if (ia === -1) return 1;
			if (ib === -1) return -1;
			return ia - ib;
		});
		return keys.map((k) => ({
			key: k || NO_STATUS_KEY,
			label: k ? titleCaseStatus(k) : "No status",
			summaries: sorted(map.get(k) ?? []),
		}));
	}

	if (opts.groupBy === "reviewDue") {
		const due: ProjectHealthSummary[] = [];
		const upcoming: ProjectHealthSummary[] = [];
		const none: ProjectHealthSummary[] = [];
		for (const s of summaries) {
			const iso = s.project.nextReview?.trim();
			const d = iso ? daysUntilCalendar(iso) : null;
			if (d === null) none.push(s);
			else if (d <= 0) due.push(s);
			else upcoming.push(s);
		}
		return [
			{key: "review-due", label: "Review due", summaries: sorted(due)},
			{key: "review-upcoming", label: "Review upcoming", summaries: sorted(upcoming)},
			{key: "review-none", label: "No review date", summaries: sorted(none)},
		].filter((g) => g.summaries.length > 0);
	}

	// area: configured areas first (in index order), then unassigned, then orphan area files.
	const byAreaPath = new Map<string, ProjectHealthSummary[]>();
	for (const s of summaries) {
		const files = s.project.areaFiles;
		if (files.length === 0) {
			byAreaPath.set("__none__", [...(byAreaPath.get("__none__") ?? []), s]);
		} else {
			for (const af of files) byAreaPath.set(af.path, [...(byAreaPath.get(af.path) ?? []), s]);
		}
	}
	const out: DashboardProjectGroup[] = [];
	for (const a of opts.areas) {
		const list = byAreaPath.get(a.file.path);
		if (list?.length) {
			out.push({key: `area:${a.file.path}`, label: a.name, icon: a.icon, summaries: sorted(list)});
			byAreaPath.delete(a.file.path);
		}
	}
	const unassigned = byAreaPath.get("__none__");
	if (unassigned?.length) {
		out.push({key: "area:__none__", label: "Unassigned", summaries: sorted(unassigned)});
		byAreaPath.delete("__none__");
	}
	for (const [path, list] of byAreaPath) {
		if (!list.length) continue;
		const label = areaNameOf(list[0]!) || path.split("/").pop()?.replace(/\.md$/i, "") || "Other";
		out.push({key: `area:${path}`, label, summaries: sorted(list)});
	}
	return out;
}
