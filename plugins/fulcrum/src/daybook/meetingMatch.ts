import type {DaybookCalendarEvent, DaybookMeetingCard, DaybookMeetingNote} from "./types";

/** YYYY-MM-DD in the system's local timezone (matches how `startTime`/calendar times are entered). */
function localDate(iso: string): string {
	const d = new Date(iso);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function sameInstant(a: string | null, b: string): boolean {
	if (!a) return false;
	const ta = Date.parse(a);
	const tb = Date.parse(b);
	return Number.isFinite(ta) && Number.isFinite(tb) && ta === tb;
}

/**
 * Matches meeting notes to calendar events per docs/notes/unified-timeline-design.md's rule, in
 * order, and NEVER on `event_id` alone (a recurring series shares one id across every occurrence):
 *
 *   1. same event_id AND the note's startTime equals the event's start (or its occurrence)
 *   2. same event_id on the same local date (covers one occurrence moved after the note was written)
 *   3. otherwise unmatched (the UI offers "link to event" on either side)
 *
 * One event matches at most one note (first rule-1 hit wins, then first rule-2 hit among what's
 * left); a note that matches nothing, and an event that matches nothing, both come back as their
 * own unmatched card so the caller can render "link to event" / "no note yet".
 */
export function matchMeetingNotes(
	events: DaybookCalendarEvent[],
	notes: DaybookMeetingNote[],
): DaybookMeetingCard[] {
	const unmatchedNotes = new Set(notes);
	const cards: DaybookMeetingCard[] = [];

	for (const event of events) {
		const candidates = [...unmatchedNotes].filter((n) => n.eventId === event.id);

		const byTime = candidates.find(
			(n) => sameInstant(n.startTime, event.start) || sameInstant(n.startTime, event.occurrence),
		);
		if (byTime) {
			unmatchedNotes.delete(byTime);
			cards.push({event, note: byTime, matchReason: "event_id_and_time"});
			continue;
		}

		const byDate = candidates.find((n) => n.startTime && localDate(n.startTime) === localDate(event.occurrence));
		if (byDate) {
			unmatchedNotes.delete(byDate);
			cards.push({event, note: byDate, matchReason: "event_id_and_date"});
			continue;
		}

		cards.push({event, note: null, matchReason: "unmatched_event"});
	}

	for (const note of unmatchedNotes) {
		cards.push({event: null, note, matchReason: "unmatched_note"});
	}

	return cards;
}
