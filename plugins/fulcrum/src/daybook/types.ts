/**
 * The Daybook unified timeline: docs/notes/unified-timeline-design.md and docs/notes/cards-design.md
 * in the Daybook repo (sibling to this one). This file mirrors `GET /v1/timeline/range`'s response
 * shape exactly — see server/src/routes/timeline.ts there. Keep it a plain data contract; no Obsidian
 * imports here, so it stays trivially unit-testable.
 */

/** Every kind the range endpoint can return today. Vault notes/meetings join in a later server phase. */
export type DaybookKind =
	| "checkin"
	| "trip"
	| "workout"
	| "meal"
	| "drink"
	| "fillup"
	| "medication"
	| "event"
	| "media"
	| "note"
	| "entry"
	| "task"
	| "tally";

export interface DaybookTimelineItem {
	ts: string;
	ends_at: string | null;
	kind: DaybookKind | string;
	title: string | null;
	subtitle: string | null;
	ref_id: string;
	/** Kind-specific; see docs/notes/cards-design.md in the Daybook repo. */
	detail: Record<string, unknown>;
	source: string | null;
	/** "personal" for every item today — real domain detection (calendar account, vault folder) is a later phase. */
	domain: "work" | "personal" | string;
	project: string | null;
	tags: string[];
	has_note: boolean;
	running: boolean;
}

export interface DaybookRangeResponse {
	items: DaybookTimelineItem[];
	next_cursor: string | null;
}

export interface DaybookRangeQuery {
	/** YYYY-MM-DD, America/Los_Angeles, inclusive. */
	from?: string;
	/** YYYY-MM-DD, America/Los_Angeles, inclusive. */
	to?: string;
	/** Comma-separated kinds. */
	kind?: string;
	domain?: "work" | "personal";
	project?: string;
	tag?: string;
	/** Matches title/subtitle substring. */
	q?: string;
	cursor?: string;
	limit?: number;
	order?: "asc" | "desc";
}

/** `daybook-cal events` output — see spikes/calendar-bridge/cli/Sources/daybook-cal/main.swift. */
export interface DaybookCalendarEvent {
	/**
	 * `calendarItemExternalIdentifier`. Kept for reference/debugging only — confirmed 2026-12-02 that
	 * it's NOT stable (it's reissued when a CalDAV/Exchange account is re-added to a Mac, even for a
	 * non-recurring event). Match meeting notes on `content_id` instead.
	 */
	id: string;
	/**
	 * MD5 of `"yyyy-MM-ddTHHmm-Title"` (this occurrence's local date/time + trimmed title) — the exact
	 * same string the meeting-note Shortcut already uses as the note's filename, so both sides compute
	 * it identically with no dependency on any calendar backend's own bookkeeping.
	 */
	content_id: string;
	title: string;
	/** ISO 8601. Original start of this occurrence; stays put if only this occurrence is moved. */
	occurrence: string;
	/** ISO 8601. */
	start: string;
	/** ISO 8601. */
	end: string;
	allDay: boolean;
	recurring: boolean;
	calendar: string;
	account: string;
}

export interface DaybookCalendarEventsResult {
	from: string;
	to: string;
	count: number;
	events: DaybookCalendarEvent[];
}

export type DaybookCalendarStatus =
	| "notDetermined"
	| "restricted"
	| "denied"
	| "fullAccess"
	| "writeOnly"
	| "authorized"
	| "unknown";

/** A vault note carrying meeting frontmatter (`event_id`, `startTime`, optional `occurrence`). */
export interface DaybookMeetingNote {
	path: string;
	title: string;
	/** Frontmatter `event_id` — MD5 of the note's own filename stem; compare against an event's `content_id`. */
	eventId: string;
	/** ISO 8601 or any Date-parseable string, from frontmatter `startTime`. */
	startTime: string | null;
	/** Frontmatter `occurrence`, if the meeting-note Shortcut was ever updated to write it (open decision in the design doc). */
	occurrence: string | null;
}

/** One real-world meeting: a calendar event, its matched note (if any), or both. */
export interface DaybookMeetingCard {
	event: DaybookCalendarEvent | null;
	note: DaybookMeetingNote | null;
	/** Why `note` was chosen, or why nothing matched — surfaced in the UI, not just for debugging. */
	matchReason: "content_id" | "title_and_date" | "unmatched_note" | "unmatched_event";
}
