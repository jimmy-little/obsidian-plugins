/**
 * Future placeholders for a repeating Apple Reminder. Reminders keeps a single live reminder per series (its
 * due date rolls forward when completed), so Fulcrum draws the later occurrences itself, like the "ghost"
 * entries of repeating task notes.
 *
 * `recurrence` comes verbatim from remctl. Shapes seen (EventKit weekdays: 1 = Sunday … 7 = Saturday;
 * `weekNumber` 0 = every week, 1..4 = nth, -1 = last):
 *   {frequency: "daily"|"yearly", interval}
 *   {frequency: "weekly", interval, daysOfWeek: [2, 4, 6], daysOfWeekDetailed: [{weekNumber: 0, dayOfTheWeek: 2}, …]}
 *   {frequency: "monthly", interval, daysOfMonth: [1, 15]}
 *   {frequency: "monthly", interval, daysOfWeek: [6], daysOfWeekDetailed: [{weekNumber: 4, dayOfTheWeek: 6}]}
 * A rule with any other key (end date, count, …) isn't stepped, so it gets no placeholders rather than
 * wrong ones. Pure: no Obsidian imports.
 */
import type {DaybookReminder} from "./reminders";

type Frequency = "daily" | "weekly" | "monthly" | "yearly";
const FREQUENCIES: readonly string[] = ["daily", "weekly", "monthly", "yearly"];
const KNOWN_KEYS = new Set(["frequency", "interval", "daysOfWeek", "daysOfWeekDetailed", "daysOfMonth"]);

export interface ParsedRecurrence {
	frequency: Frequency;
	interval: number;
	/** Weekly: weekdays (1 = Sunday … 7). */
	weekdays: number[];
	/** Monthly: nth weekday rules. */
	nthWeekdays: {weekNumber: number; weekday: number}[];
	/** Monthly: days of the month. */
	monthDays: number[];
}

const ints = (v: unknown): number[] => (Array.isArray(v) ? v.map(Number).filter((n) => Number.isInteger(n)) : []);

/** The rule, if Fulcrum can step it. */
export function parseRecurrence(rule: Record<string, unknown> | null | undefined): ParsedRecurrence | null {
	if (!rule) return null;
	if (Object.keys(rule).some((k) => rule[k] != null && !KNOWN_KEYS.has(k))) return null;
	const freq = typeof rule.frequency === "string" ? rule.frequency.toLowerCase() : "";
	if (!FREQUENCIES.includes(freq)) return null;
	const n = rule.interval == null ? 1 : Number(rule.interval);
	if (!Number.isInteger(n) || n < 1 || n > 999) return null;
	const frequency = freq as Frequency;
	const detailed = Array.isArray(rule.daysOfWeekDetailed)
		? (rule.daysOfWeekDetailed as Record<string, unknown>[]).map((d) => ({
				weekNumber: Number(d.weekNumber ?? 0),
				weekday: Number(d.dayOfTheWeek),
			}))
		: [];
	const weekdays = ints(rule.daysOfWeek);
	const monthDays = ints(rule.daysOfMonth);
	// Extras only make sense on weekly/monthly; on daily/yearly they'd change the meaning, so don't guess.
	if ((frequency === "daily" || frequency === "yearly") && (weekdays.length || detailed.length || monthDays.length)) return null;
	if (frequency === "weekly" && (monthDays.length || detailed.some((d) => d.weekNumber !== 0))) return null;
	if (frequency === "monthly" && weekdays.length && !detailed.length) return null;
	return {
		frequency,
		interval: n,
		weekdays: frequency === "weekly" ? (weekdays.length ? weekdays : detailed.map((d) => d.weekday)) : [],
		nthWeekdays: frequency === "monthly" ? detailed : [],
		monthDays: frequency === "monthly" ? monthDays : [],
	};
}

/** Kept for callers that only want to know whether the rule is a plain `every N <unit>`. */
export function simpleRecurrence(rule: Record<string, unknown> | null | undefined): {frequency: Frequency; interval: number} | null {
	const p = parseRecurrence(rule);
	if (!p || p.weekdays.length || p.nthWeekdays.length || p.monthDays.length) return null;
	return {frequency: p.frequency, interval: p.interval};
}

const pad = (n: number) => String(n).padStart(2, "0");
const isoOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function stepPlain(from: Date, rule: {frequency: Frequency; interval: number}, times: number): Date {
	const d = new Date(from);
	const n = rule.interval * times;
	if (rule.frequency === "daily") d.setDate(d.getDate() + n);
	else if (rule.frequency === "weekly") d.setDate(d.getDate() + 7 * n);
	else {
		const day = from.getDate();
		d.setDate(1);
		if (rule.frequency === "monthly") d.setMonth(d.getMonth() + n);
		else d.setFullYear(d.getFullYear() + n);
		const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
		d.setDate(Math.min(day, last)); // Jan 31 -> Feb 28, not Mar 3
	}
	return d;
}

const DAY_MS = 86_400_000;
const dayNumber = (d: Date) => Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS);

/** Is `day` the `weekNumber`-th (or last, -1) `weekday` of its month? */
function isNthWeekday(day: Date, weekNumber: number, weekday: number): boolean {
	if (day.getDay() + 1 !== weekday) return false;
	if (weekNumber === -1) return day.getDate() + 7 > new Date(day.getFullYear(), day.getMonth() + 1, 0).getDate();
	return Math.ceil(day.getDate() / 7) === weekNumber;
}

/** Dates (after `base`, up to `untilIso`) the rule falls on, in order. */
function occurrenceDays(base: Date, rule: ParsedRecurrence, untilIso: string, maxCount: number): Date[] {
	const out: Date[] = [];
	const plain = !rule.weekdays.length && !rule.nthWeekdays.length && !rule.monthDays.length;
	if (plain) {
		for (let i = 1; i <= maxCount; i++) {
			const day = stepPlain(base, rule, i);
			if (isoOf(day) > untilIso) break;
			out.push(day);
		}
		return out;
	}
	const baseWeekStart = dayNumber(base) - base.getDay(); // Sunday-start weeks
	for (let i = 1; out.length < maxCount; i++) {
		const day = new Date(base);
		day.setDate(base.getDate() + i);
		if (isoOf(day) > untilIso) break;
		let hit = false;
		if (rule.frequency === "weekly") {
			const weeks = Math.floor((dayNumber(day) - day.getDay() - baseWeekStart) / 7);
			hit = weeks % rule.interval === 0 && rule.weekdays.includes(day.getDay() + 1);
		} else {
			const months = (day.getFullYear() - base.getFullYear()) * 12 + day.getMonth() - base.getMonth();
			if (months % rule.interval === 0) {
				hit =
					rule.monthDays.includes(day.getDate()) ||
					rule.nthWeekdays.some((n) => isNthWeekday(day, n.weekNumber, n.weekday));
			}
		}
		if (hit) out.push(day);
	}
	return out;
}

/**
 * Placeholders for the occurrences after `reminder`'s own due date, up to and including `untilIso`
 * (YYYY-MM-DD). Each is a copy of the reminder with a shifted due date, a unique uuid and `ghost: true`.
 */
export function ghostOccurrences(reminder: DaybookReminder, untilIso: string, maxCount = 60): DaybookReminder[] {
	if (reminder.completed || reminder.ghost || !reminder.due_date) return [];
	const rule = parseRecurrence(reminder.recurrence);
	if (!rule) return [];
	const [y, m, d] = reminder.due_date.split("-").map(Number);
	if (!y || !m || !d) return [];
	const base = new Date(y, m - 1, d, 12, 0, 0, 0);
	const timed = reminder.due_at && !reminder.all_day ? new Date(reminder.due_at) : null;
	return occurrenceDays(base, rule, untilIso, maxCount).map((day) => {
		const iso = isoOf(day);
		let dueAt = reminder.due_at;
		if (timed && Number.isFinite(timed.getTime())) {
			const t = new Date(timed);
			t.setFullYear(day.getFullYear(), day.getMonth(), day.getDate());
			dueAt = t.toISOString().replace(/\.\d{3}Z$/, "Z");
		}
		return {...reminder, uuid: `${reminder.uuid}@${iso}`, due_date: iso, due_at: dueAt, ghost: true};
	});
}
