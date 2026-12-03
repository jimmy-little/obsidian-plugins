import type {DaybookCalendarEvent, DaybookMeetingCard, DaybookMeetingNote} from "./types";

/** YYYY-MM-DD in the system's local timezone (matches how `startTime`/calendar times are entered). */
function localDate(iso: string): string {
	const d = new Date(iso);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/**
 * Matches meeting notes to calendar events per docs/notes/unified-timeline-design.md's rule, in
 * order:
 *
 *   1. the note's event_id equals the event's content_id (MD5 of "yyyy-MM-ddTHHmm-Title" — the
 *      note's own filename stem, computed the same way by the meeting-note Shortcut and by
 *      daybook-cal; see types.ts). Exact by construction: title and occurrence time are both baked
 *      into the hash, so this never needs a separate time check the way a raw platform id would.
 *   2. same title (trimmed) on the same local date (covers the note's own meeting being renamed or
 *      moved by a few minutes after the Shortcut ran, which changes the hash)
 *   3. otherwise unmatched (the UI offers "link to event" on either side)
 *
 * (Confirmed 2026-12-02: EventKit's `calendarItemExternalIdentifier` is NOT a safe match key — it's
 * reissued whenever a CalDAV/Exchange account is re-added to a Mac, for recurring AND one-off events
 * alike. That's why content_id exists; don't reintroduce id-based matching.)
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
		const byContentId = [...unmatchedNotes].find((n) => n.eventId === event.content_id);
		if (byContentId) {
			unmatchedNotes.delete(byContentId);
			cards.push({event, note: byContentId, matchReason: "content_id"});
			continue;
		}

		const byTitleAndDate = [...unmatchedNotes].find(
			(n) => n.title.trim() === event.title.trim() && n.startTime && localDate(n.startTime) === localDate(event.occurrence),
		);
		if (byTitleAndDate) {
			unmatchedNotes.delete(byTitleAndDate);
			cards.push({event, note: byTitleAndDate, matchReason: "title_and_date"});
			continue;
		}

		cards.push({event, note: null, matchReason: "unmatched_event"});
	}

	for (const note of unmatchedNotes) {
		cards.push({event: null, note, matchReason: "unmatched_note"});
	}

	return cards;
}
