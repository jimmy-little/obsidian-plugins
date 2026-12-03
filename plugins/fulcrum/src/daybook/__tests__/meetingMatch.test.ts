import {describe, expect, it} from "vitest";
import {matchMeetingNotes} from "../meetingMatch";
import type {DaybookCalendarEvent, DaybookMeetingNote} from "../types";

function event(partial: Partial<DaybookCalendarEvent>): DaybookCalendarEvent {
	return {
		id: "raw-platform-id-not-used-for-matching",
		content_id: "041bdbc71213910ab3a60fff31db24ca",
		title: "Standup",
		occurrence: "2026-12-02T17:00:00Z",
		start: "2026-12-02T17:00:00Z",
		end: "2026-12-02T17:30:00Z",
		allDay: false,
		recurring: false,
		calendar: "Work",
		account: "Exchange",
		...partial,
	};
}

function note(partial: Partial<DaybookMeetingNote>): DaybookMeetingNote {
	return {
		path: "35 Tasks/Meetings/standup.md",
		title: "Standup",
		eventId: "041bdbc71213910ab3a60fff31db24ca",
		startTime: "2026-12-02T17:00:00Z",
		occurrence: null,
		...partial,
	};
}

describe("matchMeetingNotes", () => {
	it("matches by content_id", () => {
		const cards = matchMeetingNotes([event({})], [note({})]);
		expect(cards).toHaveLength(1);
		expect(cards[0].matchReason).toBe("content_id");
		expect(cards[0].note?.path).toBe("35 Tasks/Meetings/standup.md");
	});

	it("ignores the raw platform id entirely, even when it happens to match", () => {
		// Confirmed 2026-12-02: calendarItemExternalIdentifier gets reissued on account re-add, so it must
		// never be trusted for matching — only content_id (and the title+date fallback) count. Different
		// titles here so the title+date fallback can't paper over a wrongly-ignored id match either.
		const ev = event({id: "same-raw-id", content_id: "different-content-id", title: "Standup"});
		const n = note({eventId: "same-raw-id", title: "Not The Same Meeting"});
		const cards = matchMeetingNotes([ev], [n]);
		expect(cards).toHaveLength(2);
		expect(cards.map((c) => c.matchReason).sort()).toEqual(["unmatched_event", "unmatched_note"]);
	});

	it("falls back to title + same local date when content_id doesn't match (event rescheduled by a few minutes)", () => {
		const ev = event({content_id: "freshly-computed-hash", occurrence: "2026-12-02T17:10:00Z"});
		const n = note({eventId: "stale-hash-from-when-the-note-was-written", startTime: "2026-12-02T17:00:00Z"});
		const cards = matchMeetingNotes([ev], [n]);
		expect(cards[0].matchReason).toBe("title_and_date");
	});

	it("doesn't match on title alone across different days (recurring series)", () => {
		const ev = event({content_id: "this-weeks-hash", occurrence: "2026-12-09T17:00:00Z"});
		const n = note({eventId: "last-weeks-hash", startTime: "2026-12-02T17:00:00Z"}); // last week's occurrence's note
		const cards = matchMeetingNotes([ev], [n]);
		expect(cards).toHaveLength(2);
		expect(cards.map((c) => c.matchReason).sort()).toEqual(["unmatched_event", "unmatched_note"]);
	});

	it("leaves an event with no matching note as unmatched_event", () => {
		const cards = matchMeetingNotes([event({content_id: "nobody-has-this-hash"})], []);
		expect(cards[0]).toMatchObject({event: expect.anything(), note: null, matchReason: "unmatched_event"});
	});

	it("leaves a note with no matching event as unmatched_note", () => {
		const cards = matchMeetingNotes([], [note({})]);
		expect(cards[0]).toMatchObject({event: null, note: expect.anything(), matchReason: "unmatched_note"});
	});

	it("doesn't double-assign one note to two events sharing a title+date fallback candidate", () => {
		const ev1 = event({content_id: "matches-the-note", occurrence: "2026-12-02T17:00:00Z"});
		const ev2 = event({content_id: "does-not-match-anything", occurrence: "2026-12-02T18:00:00Z"});
		const n = note({eventId: "matches-the-note", startTime: "2026-12-02T17:00:00Z"});
		const cards = matchMeetingNotes([ev1, ev2], [n]);
		const matched = cards.filter((c) => c.note !== null);
		expect(matched).toHaveLength(1);
		expect(matched[0].event?.occurrence).toBe("2026-12-02T17:00:00Z");
		expect(matched[0].matchReason).toBe("content_id");
	});
});
