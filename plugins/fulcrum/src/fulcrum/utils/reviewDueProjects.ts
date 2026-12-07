import type {ProjectHealthSummary} from "./dashboardProjectHealth";
import {toISODate} from "./calendarGrid";

/** ISO date of the Friday that ends the current work week; from a weekend, the coming Friday. */
export function workWeekEndIso(today: Date): string {
	const dow = today.getDay(); // 0 Sun … 6 Sat
	const add = dow >= 1 && dow <= 5 ? 5 - dow : dow === 6 ? 6 : 5;
	const end = new Date(today.getFullYear(), today.getMonth(), today.getDate() + add);
	return toISODate(end);
}

export type ReviewDueBuckets = {
	/** nextReview is before today. */
	overdue: ProjectHealthSummary[];
	/** nextReview is today through the end of the work week. */
	thisWeek: ProjectHealthSummary[];
};

export function bucketReviewDueProjects(
	summaries: ProjectHealthSummary[],
	todayIso: string,
	weekEndIso: string,
): ReviewDueBuckets {
	const overdue: ProjectHealthSummary[] = [];
	const thisWeek: ProjectHealthSummary[] = [];
	for (const s of summaries) {
		const nr = s.project.nextReview?.trim().slice(0, 10);
		if (!nr || !/^\d{4}-\d{2}-\d{2}$/.test(nr)) continue;
		if (nr < todayIso) overdue.push(s);
		else if (nr <= weekEndIso) thisWeek.push(s);
	}
	const byReview = (a: ProjectHealthSummary, b: ProjectHealthSummary): number =>
		(a.project.nextReview ?? "").localeCompare(b.project.nextReview ?? "") ||
		a.project.name.localeCompare(b.project.name, undefined, {sensitivity: "base"});
	return {overdue: overdue.sort(byReview), thisWeek: thisWeek.sort(byReview)};
}
