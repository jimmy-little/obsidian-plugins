/**
 * Daybook time entries as calendar blocks. An entry that crosses midnight becomes one block per day; a
 * running entry grows to "now". Pure: no Obsidian imports.
 */
import type {CalendarEvent} from "./calendarEvents";
import type {TimeSegmentActivity} from "./projectActivity";

function localDateIso(d: Date): string {
	const y = d.getFullYear();
	const mo = String(d.getMonth() + 1).padStart(2, "0");
	const day = String(d.getDate()).padStart(2, "0");
	return `${y}-${mo}-${day}`;
}

export function timeSegmentsToCalendarEvents(
	segments: Array<TimeSegmentActivity & {projectPath?: string | null}>,
	range: {startMs: number; endMs: number},
	deps: {
		accentFor: (projectPath: string | null) => string | null;
		open: (seg: TimeSegmentActivity) => void;
		nowMs?: number;
	},
): CalendarEvent[] {
	const now = deps.nowMs ?? Date.now();
	const out: CalendarEvent[] = [];
	for (const seg of segments) {
		const end = seg.endMs ?? now;
		if (end <= seg.startMs) continue;
		if (end < range.startMs || seg.startMs > range.endMs) continue;
		const accentCss = deps.accentFor(seg.projectPath ?? null) ?? "var(--color-green)";
		let cursor = seg.startMs;
		while (cursor < end) {
			const day = new Date(cursor);
			const nextMidnight = new Date(day.getFullYear(), day.getMonth(), day.getDate() + 1).getTime();
			const pieceEnd = Math.min(end, nextMidnight);
			if (pieceEnd >= range.startMs && cursor <= range.endMs) {
				out.push({
					kind: "logged",
					dateIso: localDateIso(day),
					startMinutes: day.getHours() * 60 + day.getMinutes(),
					durationMinutes: Math.max(1, Math.round((pieceEnd - cursor) / 60000)),
					title: seg.title,
					accentCss,
					open: () => deps.open(seg),
					timerEntryId: seg.id,
					timerStartMs: seg.startMs,
					isActiveTimer: seg.endMs == null,
				});
			}
			cursor = pieceEnd;
		}
	}
	return out;
}

/**
 * A project's tracked total with its Daybook time entries in it. A note that has Daybook entries counts by
 * those entries instead of its frontmatter total (or meeting length), so nothing is counted twice; time on
 * reminders and other notes counted toward the project adds to it. Running entries count up to now.
 */
export function projectTrackedMinutesWithTimeEntries(
	aggregatedTrackedMinutes: number,
	trackedMinutesByPath: Record<string, number> | undefined,
	segments: TimeSegmentActivity[],
	nowMs: number = Date.now(),
): number {
	let total = aggregatedTrackedMinutes;
	const replaced = new Set<string>();
	let ms = 0;
	for (const seg of segments) {
		if (!replaced.has(seg.key)) {
			replaced.add(seg.key);
			total -= trackedMinutesByPath?.[seg.key] ?? 0;
		}
		ms += Math.max(0, (seg.endMs ?? nowMs) - seg.startMs);
	}
	return Math.max(0, total + Math.round(ms / 60000));
}
