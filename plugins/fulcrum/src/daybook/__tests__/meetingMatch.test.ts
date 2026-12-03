import {describe, expect, it} from "vitest";
import {matchMeetingNotes} from "../meetingMatch";
import type {DaybookCalendarEvent, DaybookMeetingNote} from "../types";

function event(partial: Partial<DaybookCalendarEvent>): DaybookCalendarEvent {
	return {
		id: "ev-1",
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
		eventId: "ev-1",
		startTime: "2026-12-02T17:00:00Z",
		occurrence: null,
		...partial,
	};
}

describe("matchMeetingNotes", () => {
	it("matches by event_id + exact start time", () => {
		const cards = matchMeetingNotes([event({})], [note({})]);
		expect(cards).toHaveLength(1);
		expect(cards[0].matchReason).toBe("event_id_and_time");
		expect(cards[0].note?.path).toBe("35 Tasks/Meetings/standup.md");
	});

	it("matches by event_id + occurrence when startTime isn't the event's own start (occurrence moved)", () => {
		const ev = event({start: "2026-12-02T18:00:00Z", occurrence: "2026-12-02T17:00:00Z"});
		const n = note({startTime: "2026-12-02T17:00:00Z"});
		const cards = matchMeetingNotes([ev], [n]);
		expect(cards[0].matchReason).toBe("event_id_and_time");
	});

	it("falls back to same event_id + same local date when the time doesn't line up", () => {
		const ev = event({occurrence: "2026-12-02T17:00:00Z"});
		const n = note({startTime: "2026-12-02T09:00:00Z"}); // same day, different time (note edited after the fact)
		const cards = matchMeetingNotes([ev], [n]);
		expect(cards[0].matchReason).toBe("event_id_and_date");
	});

	it("never matches on event_id alone across different days (recurring series)", () => {
		const ev = event({occurrence: "2026-12-09T17:00:00Z", start: "2026-12-09T17:00:00Z"});
		const n = note({startTime: "2026-12-02T17:00:00Z"}); // last week's occurrence's note
		const cards = matchMeetingNotes([ev], [n]);
		expect(cards).toHaveLength(2);
		expect(cards.map((c) => c.matchReason).sort()).toEqual(["unmatched_event", "unmatched_note"]);
	});

	it("leaves an event with no matching note as unmatched_event", () => {
		const cards = matchMeetingNotes([event({id: "ev-2"})], []);
		expect(cards[0]).toMatchObject({event: expect.anything(), note: null, matchReason: "unmatched_event"});
	});

	it("leaves a note with no matching event as unmatched_note", () => {
		const cards = matchMeetingNotes([], [note({})]);
		expect(cards[0]).toMatchObject({event: null, note: expect.anything(), matchReason: "unmatched_note"});
	});

	it("doesn't double-assign one note to two events sharing its event_id", () => {
		const ev1 = event({id: "ev-1", occurrence: "2026-12-02T17:00:00Z", start: "2026-12-02T17:00:00Z"});
		const ev2 = event({id: "ev-1", occurrence: "2026-12-09T17:00:00Z", start: "2026-12-09T17:00:00Z"});
		const n = note({startTime: "2026-12-02T17:00:00Z"});
		const cards = matchMeetingNotes([ev1, ev2], [n]);
		const matched = cards.filter((c) => c.note !== null);
		expect(matched).toHaveLength(1);
		expect(matched[0].event?.occurrence).toBe("2026-12-02T17:00:00Z");
	});
});
