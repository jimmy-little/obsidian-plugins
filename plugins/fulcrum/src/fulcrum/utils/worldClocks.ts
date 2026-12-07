import {localDateIsoFromDate} from "./dateTimeParse";

/** Local calendar date + minutes from an ISO timestamp (honors `Z` / offsets). */
export function localDateAndStartMinutes(iso: string): {
	dateIso: string;
	startMinutes: number | null;
} {
	const d = new Date(iso);
	if (Number.isNaN(d.getTime())) {
		return {dateIso: iso.slice(0, 10), startMinutes: null};
	}
	return {
		dateIso: localDateIsoFromDate(d),
		startMinutes: d.getHours() * 60 + d.getMinutes(),
	};
}

/** True when a timed occurrence has already ended (all-day today stays current). */
export function occurrenceIsPast(
	dateIso: string,
	startMinutes: number | null,
	durationMinutes: number | null,
	now?: Date,
): boolean {
	const at = now ?? new Date();
	const today = localDateIsoFromDate(at);
	if (!dateIso || dateIso < today) return true;
	if (dateIso > today) return false;
	if (startMinutes == null) return false;
	const endMinutes = startMinutes + Math.max(0, durationMinutes ?? 0);
	const nowMinutes = at.getHours() * 60 + at.getMinutes();
	return nowMinutes >= endMinutes && nowMinutes >= startMinutes;
}

export const WORLD_CLOCK_DAY_START_HOUR = 7;
export const WORLD_CLOCK_DAY_END_HOUR = 19;

export type WorldClockZone = {
	label: string;
	/** IANA zone; empty/null = local. */
	timeZone: string | null;
};

export function parseWorldClockSettings(raw: string): WorldClockZone[] {
	const rows = raw
		.split(/[,\r\n]+/)
		.map((s) => s.trim())
		.filter(Boolean)
		.map((part) => {
			const pipe = part.indexOf("|");
			if (pipe < 0) return {label: part, timeZone: null};
			const label = part.slice(0, pipe).trim();
			const timeZone = part.slice(pipe + 1).trim();
			return {label: label || timeZone || "Local", timeZone: timeZone || null};
		});
	return rows.length > 0 ? rows : [
		{label: "HOME", timeZone: null},
	];
}

export function hourInTimeZone(now: Date, timeZone: string | null): number {
	if (!timeZone) return now.getHours();
	try {
		const hourRaw = new Intl.DateTimeFormat("en-US", {
			timeZone,
			hour: "numeric",
			hourCycle: "h23",
		}).format(now);
		const hour = Number.parseInt(hourRaw, 10);
		return Number.isFinite(hour) ? hour : now.getHours();
	} catch {
		return now.getHours();
	}
}

/** Minutes from local midnight in the given zone (0–1439). */
export function minutesInTimeZone(now: Date, timeZone: string | null): number {
	if (!timeZone) return now.getHours() * 60 + now.getMinutes();
	try {
		const parts = new Intl.DateTimeFormat("en-US", {
			timeZone,
			hour: "numeric",
			minute: "2-digit",
			hourCycle: "h23",
		}).formatToParts(now);
		const hour = Number.parseInt(parts.find((p) => p.type === "hour")?.value ?? "", 10);
		const minute = Number.parseInt(parts.find((p) => p.type === "minute")?.value ?? "", 10);
		if (!Number.isFinite(hour) || !Number.isFinite(minute)) {
			return now.getHours() * 60 + now.getMinutes();
		}
		return hour * 60 + minute;
	} catch {
		return now.getHours() * 60 + now.getMinutes();
	}
}

/** Offset from UTC in minutes for a zone at `now` (DST-aware); null zone = this device's local zone. */
export function utcOffsetMinutes(now: Date, timeZone: string | null): number {
	if (!timeZone) return -now.getTimezoneOffset();
	try {
		const parts = new Intl.DateTimeFormat("en-US", {
			timeZone,
			hourCycle: "h23",
			year: "numeric",
			month: "numeric",
			day: "numeric",
			hour: "numeric",
			minute: "numeric",
			second: "numeric",
		}).formatToParts(now);
		const n = (type: string): number => Number(parts.find((p) => p.type === type)?.value);
		const asUtc = Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second"));
		const real = Math.floor(now.getTime() / 1000) * 1000;
		return Math.round((asUtc - real) / 60000);
	} catch {
		return -now.getTimezoneOffset();
	}
}

/**
 * West to east: ordered by UTC offset, not by the clock reading, so a zone that has already rolled
 * past midnight (Paris at 00:30 while it's evening in the US) never jumps to the front. Ties by label.
 */
export function sortWorldClocksByLocalTime<T extends {label: string; timeZone: string | null}>(
	clocks: T[],
	now: Date,
): T[] {
	return [...clocks].sort((a, b) => {
		const diff = utcOffsetMinutes(now, a.timeZone) - utcOffsetMinutes(now, b.timeZone);
		if (diff !== 0) return diff;
		return a.label.localeCompare(b.label);
	});
}

export function isDaytimeInTimeZone(
	now: Date,
	timeZone: string | null,
	dayStartHour = WORLD_CLOCK_DAY_START_HOUR,
	dayEndHour = WORLD_CLOCK_DAY_END_HOUR,
): boolean {
	const hour = hourInTimeZone(now, timeZone);
	return hour >= dayStartHour && hour < dayEndHour;
}

export function formatClockTimeInZone(now: Date, timeZone: string | null): string {
	try {
		return new Intl.DateTimeFormat(undefined, {
			timeZone: timeZone ?? undefined,
			hour: "numeric",
			minute: "2-digit",
		}).format(now);
	} catch {
		return new Intl.DateTimeFormat(undefined, {hour: "numeric", minute: "2-digit"}).format(now);
	}
}
