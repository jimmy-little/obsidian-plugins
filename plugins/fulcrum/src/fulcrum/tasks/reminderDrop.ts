import type {DaybookReminder} from "../../daybook/reminders";

export const FULCRUM_REMINDER_MIME = "application/x-fulcrum-reminder+json";

function pad(n: number): string {
	return String(n).padStart(2, "0");
}

/**
 * Due value to send to the Bridge when a reminder is dropped on another day. All-day reminders get the
 * plain date; timed ones keep their local time of day (sent as an instant, which the Bridge reads back
 * into local date/time components).
 */
export function reminderDueOnDay(r: Pick<DaybookReminder, "all_day" | "due_at">, dateIso: string): string {
	if (r.all_day || !r.due_at) return dateIso;
	const old = new Date(r.due_at);
	if (Number.isNaN(old.getTime())) return dateIso;
	const [y, m, d] = dateIso.split("-").map(Number);
	const next = new Date(y!, m! - 1, d!, old.getHours(), old.getMinutes(), 0, 0);
	if (Number.isNaN(next.getTime())) return dateIso;
	return next.toISOString().replace(/\.\d{3}Z$/, "Z");
}

/** Minutes after local midnight for a timed reminder; null for all-day / undated. */
export function reminderStartMinutes(r: Pick<DaybookReminder, "all_day" | "due_at">): number | null {
	if (r.all_day || !r.due_at) return null;
	const d = new Date(r.due_at);
	if (Number.isNaN(d.getTime())) return null;
	return d.getHours() * 60 + d.getMinutes();
}

export function localDateIsoOf(d: Date): string {
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}
