import type {FulcrumHost} from "../pluginBridge";
import type {ProjectLogActivityEntry} from "../projectNote";
import {
	isDoneStatus,
	normalizeStatusKey,
	parseBlockedStatusSet,
	parseDoneStatusSet,
	type FulcrumSettings,
} from "../settingsDefaults";
import type {IndexedProject, IndexedTask, ProjectRollup} from "../types";
import {daysUntilCalendar} from "./dates";
import {projectReviewIsOverdue} from "./projectSidebarCounts";
import {findMostRecentProjectActivity, type ActivityRowModel} from "./projectActivity";

/** Rollup + its project-log entries — the one load every dashboard section derives from. */
export type ProjectHealthInput = {
	rollup: ProjectRollup;
	logEntries: ProjectLogActivityEntry[];
};

/**
 * Single shared loader: stats, cards, and the activity feed all derive from this one pass, instead
 * of loading rollups twice (once for a stats snapshot, once for activity) as the old DashboardMain did.
 */
export async function loadDashboardProjectHealthInputs(
	plugin: FulcrumHost,
	settings: FulcrumSettings,
	projects: IndexedProject[],
): Promise<ProjectHealthInput[]> {
	const inputs = await Promise.all(
		projects.map(async (p): Promise<ProjectHealthInput | null> => {
			const rollup = await plugin.vaultIndex.getProjectRollup(p.file.path, settings);
			// A reindex racing this load can hand back a rollup for a project that just
			// vanished (renamed/deleted mid-load) — its `project` comes back unset.
			if (!rollup?.project) {
				if (rollup) {
					console.warn(
						`Fulcrum dashboard: rollup for "${p.file.path}" has no project, skipping`,
						rollup,
					);
				}
				return null;
			}
			const logEntries = await plugin.loadProjectLogActivity(p.file.path);
			return {rollup, logEntries};
		}),
	);
	return inputs.filter((x): x is ProjectHealthInput => x != null);
}

/**
 * A project is "blocked" when any open task carries the configured blocked status — not a new
 * project-status literal, so the user's own status vocab (`settings.projectStatuses`) stays untouched.
 */
export function isProjectBlocked(tasks: IndexedTask[], settings: FulcrumSettings): boolean {
	const blockedSet = parseBlockedStatusSet(settings.taskBlockedStatuses);
	if (blockedSet.size === 0) return false;
	const doneSet = parseDoneStatusSet(settings.taskDoneStatuses);
	return tasks.some(
		(t) =>
			!isDoneStatus(t.status, doneSet) &&
			!t.completedDate?.trim() &&
			blockedSet.has(normalizeStatusKey(t.status)),
	);
}

export type DueStatus = "overdue" | "dueSoon" | "onTrack" | "none";

/** Uses `project.endDate` (the field the sidebar/Gantt already treat as "the" due date), not `deadline`. */
export function dueStatusFor(endDate: string | undefined, dueSoonDays = 7): DueStatus {
	if (!endDate?.trim()) return "none";
	const days = daysUntilCalendar(endDate);
	if (days == null) return "none";
	if (days < 0) return "overdue";
	if (days <= dueSoonDays) return "dueSoon";
	return "onTrack";
}

export type NextAction = {label: string; kind: "task" | "review"};

/** Earliest open task first (reuses the rollup's own precomputed `nextTasks`), else the next review date. */
export function nextActionFor(nextTasks: IndexedTask[], nextReview: string | undefined): NextAction | null {
	const next = nextTasks[0];
	if (next) return {label: next.title, kind: "task"};
	if (nextReview?.trim()) {
		const overdue = (daysUntilCalendar(nextReview) ?? 0) < 0;
		return {label: `Review due ${nextReview.slice(0, 10)}${overdue ? " (overdue)" : ""}`, kind: "review"};
	}
	return null;
}

/**
 * Days since the most recent activity for this project (same activity sources as the Activity feed —
 * tasks, notes, logs, meetings — never file mtime). Uses {@link findMostRecentProjectActivity}, which
 * tracks only the single newest timestamp instead of building a full row per historical item — doing
 * that per project (every active project, every reindex) is the difference between a cheap scan and
 * rebuilding years of activity rows 100+ times over. `null` means no activity was found at all, i.e.
 * "no recent activity" rather than a fabricated day count.
 */
export function daysSinceLastActivity(input: ProjectHealthInput, doneTask: Set<string>): number | null {
	const recent = findMostRecentProjectActivity(input, doneTask);
	if (!recent) return null;
	return Math.max(0, Math.floor((Date.now() - recent.sortMs) / 86400000));
}

export function isProjectQuiet(daysSince: number | null, thresholdDays = 14): boolean {
	return daysSince != null && daysSince >= thresholdDays;
}

export type ProjectHealthSummary = {
	project: IndexedProject;
	rollup: ProjectRollup;
	blocked: boolean;
	daysSinceActivity: number | null;
	quiet: boolean;
	reviewOverdue: boolean;
	dueStatus: DueStatus;
	nextAction: NextAction | null;
	/** Title of the most recent activity row, for the card's one-line recent-activity blurb. */
	recentActivityBlurb: string | null;
};

export function buildProjectHealthSummaries(
	inputs: ProjectHealthInput[],
	settings: FulcrumSettings,
	quietThresholdDays = 14,
): ProjectHealthSummary[] {
	const doneTask = parseDoneStatusSet(settings.taskDoneStatuses);
	return inputs
		.filter((input) => input.rollup.project != null)
		.map(({rollup, logEntries}) => {
			const recent = findMostRecentProjectActivity({rollup, logEntries}, doneTask);
			const daysSinceActivity = recent
				? Math.max(0, Math.floor((Date.now() - recent.sortMs) / 86400000))
				: null;
			return {
				project: rollup.project,
				rollup,
				blocked: isProjectBlocked(rollup.tasks, settings),
				daysSinceActivity,
				quiet: isProjectQuiet(daysSinceActivity, quietThresholdDays),
				reviewOverdue: projectReviewIsOverdue(rollup.project),
				dueStatus: dueStatusFor(rollup.project.endDate),
				nextAction: nextActionFor(rollup.nextTasks, rollup.project.nextReview),
				recentActivityBlurb: recent?.title ?? null,
			};
		});
}

export type DashboardStatTiles = {
	activeCount: number;
	blockedCount: number;
	quietCount: number;
	dueSoonOrOverdueCount: number;
	needsReviewCount: number;
	activityThisWeekCount: number;
};

/** `activityRows` is the dashboard's own already-loaded feed (any lookback) — just counts the last 7d of it. */
export function buildDashboardStatTiles(
	summaries: ProjectHealthSummary[],
	activityRows: ActivityRowModel[],
): DashboardStatTiles {
	const weekAgoMs = Date.now() - 7 * 86400000;
	return {
		activeCount: summaries.length,
		blockedCount: summaries.filter((s) => s.blocked).length,
		quietCount: summaries.filter((s) => s.quiet).length,
		dueSoonOrOverdueCount: summaries.filter((s) => s.dueStatus === "overdue" || s.dueStatus === "dueSoon")
			.length,
		needsReviewCount: summaries.filter((s) => s.reviewOverdue).length,
		activityThisWeekCount: activityRows.filter((r) => r.sortMs >= weekAgoMs).length,
	};
}

/** Which stat tile (if any) the Projects grid below is currently filtered to. */
export type StatFilterKey = "blocked" | "quiet" | "dueSoonOrOverdue" | "needsReview" | "activityThisWeek";

export function summaryMatchesStatFilter(s: ProjectHealthSummary, key: StatFilterKey): boolean {
	switch (key) {
		case "blocked":
			return s.blocked;
		case "quiet":
			return s.quiet;
		case "dueSoonOrOverdue":
			return s.dueStatus === "overdue" || s.dueStatus === "dueSoon";
		case "needsReview":
			return s.reviewOverdue;
		case "activityThisWeek":
			return s.daysSinceActivity != null && s.daysSinceActivity < 7;
	}
}
