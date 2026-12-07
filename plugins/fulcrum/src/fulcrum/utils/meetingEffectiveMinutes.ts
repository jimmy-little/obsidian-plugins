import type {IndexedMeeting} from "../types";
import {providerTimerEntries, sumEntryMinutesIncludingRunning} from "./timerEntries";

/**
 * Daybook mode: the meeting note's timer entries, or null when there are none (or timers use
 * frontmatter, where the total is already in `totalMinutesTracked`).
 */
function meetingTimerEntries(m: {file?: {path?: string}}) {
	const entries = m.file?.path ? providerTimerEntries(m.file.path) : null;
	return entries && entries.length > 0 ? entries : null;
}

/** Minutes from timers run on the meeting note (Daybook), or null when none were run. */
export function meetingTimerMinutes(m: {file?: {path?: string}}, nowMs = Date.now()): number | null {
	const entries = meetingTimerEntries(m);
	return entries ? sumEntryMinutesIncludingRunning(entries, nowMs) : null;
}

/**
 * Minutes credited for a meeting everywhere in Fulcrum. Timers run on the meeting note override the
 * schedule outright (no merging: the entries are the number, the user adjusts them for accuracy);
 * otherwise positive `totalMinutesTracked` (configured FM field), then indexed `duration`, then
 * start/end datetimes.
 */
export function meetingEffectiveMinutes(
	m: Pick<IndexedMeeting, "duration" | "totalMinutesTracked" | "date" | "endTime"> & {
		file?: {path?: string};
	},
): number {
	const timed = meetingTimerMinutes(m);
	if (timed != null) return timed;

	const tr = m.totalMinutesTracked;
	if (tr != null && Number.isFinite(tr) && tr > 0) return tr;

	const dur =
		m.duration != null && Number.isFinite(m.duration) && m.duration > 0 ? m.duration : 0;
	if (dur > 0) return dur;

	const startRaw = m.date?.trim();
	const endRaw = m.endTime?.trim();
	if (!startRaw || !endRaw) return 0;
	const startMs = Date.parse(startRaw);
	const endMs = Date.parse(endRaw);
	if (Number.isNaN(startMs) || Number.isNaN(endMs) || endMs <= startMs) return 0;
	return Math.round((endMs - startMs) / 60000);
}

/** True when FM has an explicit positive logged total (atomic double-count guard in rollups). */
export function meetingHasPositiveTrackedMinutes(
	m: Pick<IndexedMeeting, "totalMinutesTracked">,
): boolean {
	const tr = m.totalMinutesTracked;
	return tr != null && Number.isFinite(tr) && tr > 0;
}

/** Prefer meeting end/start for horizon windows; fall back to file mtime. */
export function meetingActivityMs(
	m: Pick<IndexedMeeting, "date" | "endTime" | "duration" | "totalMinutesTracked"> & {
		file: {path?: string; stat: {mtime: number}};
	},
): number {
	const endTrim = m.endTime?.trim();
	if (endTrim) {
		const t = Date.parse(endTrim);
		if (!Number.isNaN(t)) return t;
	}
	const raw = m.date?.trim() ?? "";
	if (raw) {
		const startMs = Date.parse(raw);
		if (!Number.isNaN(startMs)) {
			const eff = meetingEffectiveMinutes(m);
			if (eff > 0 && raw.length > 10) return startMs + eff * 60_000;
			return startMs;
		}
	}
	return m.file.stat.mtime;
}
