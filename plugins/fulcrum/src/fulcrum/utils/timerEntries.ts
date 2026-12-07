import type {TimerSettings} from "../../timer/settings";
import {allEntriesReadKeys} from "../../timer/settings";
import type {TimeEntry} from "../../timer/types";

function parseEntryTags(raw: unknown): string[] {
	if (Array.isArray(raw)) {
		return raw.filter((t): t is string => typeof t === "string");
	}
	if (typeof raw === "string" && raw.trim()) return [raw.trim()];
	return [];
}

/**
 * Coerce a frontmatter timestamp (number, ISO string, or YAML Date) to epoch ms.
 * Unquoted YAML datetimes become Date objects in Obsidian's metadata cache.
 */
export function parseTimerTimestampMs(raw: unknown): number | null {
	if (raw == null || raw === "") return null;
	if (raw instanceof Date) {
		const t = raw.getTime();
		return Number.isFinite(t) ? t : null;
	}
	if (typeof raw === "object" && typeof (raw as {getTime?: unknown}).getTime === "function") {
		const t = (raw as Date).getTime();
		if (Number.isFinite(t)) return t;
	}
	if (typeof raw === "number" && Number.isFinite(raw)) {
		return raw < 1e12 ? raw * 1000 : raw;
	}
	if (typeof raw === "string") {
		const n = Date.parse(raw);
		return Number.isFinite(n) ? n : null;
	}
	return null;
}

function parseTimeMs(raw: unknown): number | null {
	return parseTimerTimestampMs(raw);
}

/** True when this entry is the running session (started, not ended). */
export function isRunningTimerEntry(e: TimeEntry): boolean {
	return parseTimerTimestampMs(e.startTime) != null && parseTimerTimestampMs(e.endTime) == null;
}

/**
 * Shift a running timer's startTime. Positive offsetMinutes = more elapsed
 * (start moves earlier). Returns null when the result would be in the future
 * or the inputs are not finite.
 */
export function shiftRunningTimerStart(
	startTime: number,
	offsetMinutes: number,
	nowMs: number = Date.now(),
): number | null {
	if (!Number.isFinite(startTime) || !Number.isFinite(offsetMinutes) || offsetMinutes === 0) {
		return null;
	}
	const newStartTime = startTime - offsetMinutes * 60 * 1000;
	if (newStartTime > nowMs) return null;
	return newStartTime;
}

function parseDurationMs(raw: unknown): number {
	if (typeof raw === "number" && Number.isFinite(raw)) {
		return raw < 1e6 ? raw * 1000 : raw;
	}
	return 0;
}

function entryDedupeKey(e: TimeEntry): string {
	if (e.id) return `id:${e.id}`;
	const st = e.startTime ?? 0;
	const en = e.endTime ?? 0;
	return `t:${st}:${en}:${e.label}`;
}

/** Merge entry lists; later keys do not override earlier duplicates. */
export function dedupeEntries(entries: TimeEntry[]): TimeEntry[] {
	const seen = new Set<string>();
	const out: TimeEntry[] = [];
	for (const e of entries) {
		const k = entryDedupeKey(e);
		if (seen.has(k)) continue;
		seen.add(k);
		out.push(e);
	}
	return out;
}

function isActiveEntry(e: TimeEntry): boolean {
	return isRunningTimerEntry(e);
}

/**
 * Frontmatter stores timestamps at second precision (`YYYY-MM-DDTHH:mm:ss`),
 * so entry timestamps must be created and compared at second precision or
 * in-memory entries stop matching their own round-tripped frontmatter rows.
 */
export function entryTimestampNow(): number {
	const now = Date.now();
	return now - (now % 1000);
}

export function sameEntryTimestamp(
	a: number | null | undefined,
	b: number | null | undefined,
): boolean {
	if (a == null || b == null) return false;
	return Math.floor(a / 1000) === Math.floor(b / 1000);
}

/**
 * Prefer in-memory completed entries over stale frontmatter rows still marked running.
 * Metadata cache can lag behind disk after a stop (especially when the note is open).
 */
export function applyCompletedMemoryOverrides(
	entries: TimeEntry[],
	completedInMemory: TimeEntry[],
): TimeEntry[] {
	if (completedInMemory.length === 0) return entries;
	const out = entries.slice();
	for (const completed of completedInMemory) {
		if (completed.startTime == null || completed.endTime == null) continue;
		let idx = completed.id ? out.findIndex((e) => e.id === completed.id) : -1;
		if (idx < 0) {
			idx = out.findIndex(
				(e) => sameEntryTimestamp(e.startTime, completed.startTime) && e.endTime == null,
			);
		}
		if (idx >= 0 && out[idx]!.endTime == null) {
			const duration =
				completed.duration > 0
					? completed.duration
					: Math.max(0, completed.endTime - completed.startTime);
			out[idx] = {
				...out[idx]!,
				endTime: completed.endTime,
				duration,
				isPaused: false,
			};
		}
	}
	return normalizeTimerEntries(out);
}

/** Keep a single running entry per note (latest startTime); dedupe completed rows. */
export function normalizeTimerEntries(entries: TimeEntry[]): TimeEntry[] {
	const deduped = dedupeEntries(entries);
	const completed = deduped.filter((e) => !isActiveEntry(e));
	const actives = deduped.filter(isActiveEntry);
	if (actives.length <= 1) return deduped;
	let keep = actives[0]!;
	for (const e of actives.slice(1)) {
		if ((e.startTime ?? 0) >= (keep.startTime ?? 0)) keep = e;
	}
	return [...completed, keep];
}

function parseRawEntry(raw: unknown, index: number, filePath: string): TimeEntry | null {
	if (!raw || typeof raw !== "object") return null;
	const o = raw as Record<string, unknown>;
	const label =
		typeof o.description === "string"
			? o.description
			: typeof o.label === "string"
				? o.label
				: "";
	const startTime = parseTimeMs(o.start ?? o.startTime);
	const endTime = parseTimeMs(o.end ?? o.endTime);
	const duration = parseDurationMs(o.duration);
	const id =
		typeof o.id === "string" && o.id.trim()
			? o.id.trim()
			: `${filePath}-${index}-${startTime ?? 0}`;
	return {
		id,
		label,
		startTime,
		endTime,
		duration: duration || (startTime && endTime ? endTime - startTime : 0),
		isPaused: false,
		tags: parseEntryTags(o.tags),
	};
}

/** Inclusive local-calendar span from timer entry start/end timestamps. */
export function timeEntryDateSpan(
	entries: TimeEntry[],
): {startIso: string; endIso: string} | null {
	if (entries.length === 0) return null;
	let minMs: number | null = null;
	let maxMs: number | null = null;
	for (const e of entries) {
		if (e.startTime != null) {
			minMs = minMs == null ? e.startTime : Math.min(minMs, e.startTime);
		}
		const endMs = e.endTime ?? e.startTime;
		if (endMs != null) {
			maxMs = maxMs == null ? endMs : Math.max(maxMs, endMs);
		}
	}
	if (minMs == null || maxMs == null) return null;
	const startIso = localDateIsoFromMs(minMs);
	const endIso = localDateIsoFromMs(maxMs);
	return startIso <= endIso
		? {startIso, endIso}
		: {startIso: endIso, endIso: startIso};
}

function localDateIsoFromMs(ms: number): string {
	const d = new Date(ms);
	const y = d.getFullYear();
	const mo = String(d.getMonth() + 1).padStart(2, "0");
	const day = String(d.getDate()).padStart(2, "0");
	return `${y}-${mo}-${day}`;
}

/**
 * When time entries live on the Daybook server, entries aren't in the notes' frontmatter. The timer module
 * registers a provider (path → entries held in memory) and every caller of {@link readTimerEntriesFromFm}
 * that passes a path gets those instead, with no change at the call sites. Null restores the frontmatter.
 */
let entryProvider: ((filePath: string) => TimeEntry[]) | null = null;
export function setTimerEntryProvider(provider: ((filePath: string) => TimeEntry[]) | null): void {
	entryProvider = provider;
}

/** Entries held by the Daybook provider for a note, or null when timers use frontmatter (no provider). */
export function providerTimerEntries(filePath: string): TimeEntry[] | null {
	return entryProvider && filePath ? entryProvider(filePath) : null;
}

/** Completed entries plus the elapsed time of any running one, in minutes. */
export function sumEntryMinutesIncludingRunning(entries: TimeEntry[], nowMs: number): number {
	let ms = 0;
	for (const e of entries) {
		if (e.endTime != null) {
			ms += e.duration > 0 ? e.duration : Math.max(0, e.endTime - (e.startTime ?? 0));
		} else if (e.startTime != null) {
			ms += Math.max(0, nowMs - e.startTime);
		}
	}
	return Math.round(ms / 60000);
}

/** Read and merge timer entries from all configured frontmatter keys. */
export function readTimerEntriesFromFm(
	fm: Record<string, unknown> | undefined,
	timer: TimerSettings,
	filePath = "",
): TimeEntry[] {
	if (entryProvider && filePath) return entryProvider(filePath);
	if (!fm) return [];
	const merged: TimeEntry[] = [];
	for (const key of allEntriesReadKeys(timer)) {
		const raw = fm[key];
		if (!Array.isArray(raw)) continue;
		raw.forEach((item, i) => {
			const e = parseRawEntry(item, i, filePath);
			if (e) merged.push(e);
		});
	}
	return normalizeTimerEntries(merged);
}

/** Sum completed entry duration in minutes. */
export function sumEntryMinutes(entries: TimeEntry[]): number {
	let ms = 0;
	for (const e of entries) {
		if (e.endTime != null) {
			ms += e.duration > 0 ? e.duration : Math.max(0, (e.endTime ?? 0) - (e.startTime ?? 0));
		}
	}
	return Math.round(ms / 60000);
}

/** Canonical write key — always the primary TaskNotes-compatible field. */
export function resolveEntriesWriteKey(timer: TimerSettings): string {
	return timer.entriesKey.trim() || "timeEntries";
}
