/**
 * Apple Reminders, read from Daybook's mirror (`GET /v1/reminders`, Daybook migration 0030).
 *
 * The mirror is written by Fulcrum Bridge on the Mac (through remctl), so it has what EventKit alone
 * doesn't — sections, subtasks, synced tags, rich links, list groups — and it's reachable from Obsidian on
 * any device, including iOS. It's read-only: completing a reminder goes to the bridge (desktop only), which
 * writes Reminders, and the change comes back through the mirror.
 *
 * No Obsidian imports except `requestUrl`, so the pure helpers below run under vitest.
 */
import type {DaybookConnection} from "./connection";
import {applyReminderOverlay} from "./reminderOverlay";
import {requestUrl} from "obsidian";

export interface DaybookReminder {
	uuid: string;
	list_uuid: string;
	list: string;
	group_uuid: string | null;
	section_uuid: string | null;
	section: string | null;
	parent_uuid: string | null;
	title: string;
	notes: string | null;
	url: string | null;
	tags: string[];
	priority: "high" | "medium" | "low" | null;
	flagged: boolean;
	urgent: boolean;
	completed: boolean;
	completed_at: string | null;
	due_at: string | null;
	due_date: string | null;
	all_day: boolean;
	recurrence: Record<string, unknown> | null;
	position: number | null;
	modified_at: string | null;
	domain: "personal" | "work";
	project: string | null;
	/** Opens the reminder in Reminders.app (macOS and iOS). */
	reminders_url: string;
	/** Client-side placeholder for a later occurrence of a repeating reminder (never from the mirror). */
	ghost?: boolean;
}

export interface DaybookReminderList {
	uuid: string;
	kind: "list" | "group";
	group_uuid: string | null;
	title: string;
	color: string | null;
	symbol: string | null;
	open_count: number;
	sections: {uuid: string; title: string; position: number | null}[];
}

export interface DaybookMirrorStatus {
	synced_at: string | null;
	attempted_at?: string | null;
	ok: boolean;
	error?: string | null;
	device?: string | null;
	age_s: number | null;
}

export interface DaybookReminderQuery {
	list?: string[];
	group?: string;
	section?: string;
	/** Must have all of these tags. */
	tag?: string[];
	status?: "open" | "completed" | "all";
	q?: string;
	flagged?: boolean;
	/** Local dates (YYYY-MM-DD), inclusive. */
	dueFrom?: string;
	dueTo?: string;
	limit?: number;
}

export class DaybookRemindersError extends Error {
	constructor(
		message: string,
		readonly status?: number,
	) {
		super(message);
	}
}

export class DaybookRemindersClient {
	constructor(
		private readonly serverUrl: string,
		private readonly token: string,
	) {}

	static fromConnection(conn: DaybookConnection | null): DaybookRemindersClient | null {
		return conn ? new DaybookRemindersClient(conn.url, conn.token) : null;
	}

	private async get<T>(path: string): Promise<T> {
		const base = this.serverUrl.trim().replace(/\/+$/, "");
		let res;
		try {
			res = await requestUrl({
				url: base + path,
				method: "GET",
				headers: {Authorization: `Bearer ${this.token.trim()}`},
				throw: false,
			});
		} catch (e) {
			throw new DaybookRemindersError(`Couldn't reach Daybook at ${base}: ${e instanceof Error ? e.message : String(e)}`);
		}
		if (res.status === 403) {
			throw new DaybookRemindersError(
				"This Daybook token can't read reminders. Give it the `reminders` scope (or use a token without scopes).",
				403,
			);
		}
		if (res.status < 200 || res.status >= 300) {
			throw new DaybookRemindersError(`Daybook returned ${res.status} for ${path}`, res.status);
		}
		return res.json as T;
	}

	reminders(query: DaybookReminderQuery = {}): Promise<DaybookReminder[]> {
		return this.get<DaybookReminder[]>(`/v1/reminders?${buildReminderQuery(query)}`).then((rows) =>
			applyReminderOverlay(rows, query.status),
		);
	}

	lists(): Promise<DaybookReminderList[]> {
		return this.get("/v1/reminders/lists");
	}

	status(): Promise<DaybookMirrorStatus> {
		return this.get("/v1/reminders/status");
	}
}

export function buildReminderQuery(q: DaybookReminderQuery): string {
	const p = new URLSearchParams();
	if (q.list?.length) p.set("list", q.list.join(","));
	if (q.group) p.set("group", q.group);
	if (q.section) p.set("section", q.section);
	if (q.tag?.length) p.set("tag", q.tag.join(","));
	p.set("status", q.status ?? "open");
	if (q.q?.trim()) p.set("q", q.q.trim());
	if (q.flagged != null) p.set("flagged", String(q.flagged));
	if (q.dueFrom) p.set("due_from", q.dueFrom);
	if (q.dueTo) p.set("due_to", q.dueTo);
	p.set("limit", String(q.limit ?? 2000));
	return p.toString();
}

/** "synced 3 min ago" — and whether that's old enough that the helper is probably not running. */
export function describeMirrorAge(status: DaybookMirrorStatus | null): {text: string; stale: boolean} {
	if (!status?.synced_at || status.age_s == null) {
		return {text: "Reminders haven't synced to Daybook yet", stale: true};
	}
	const s = status.age_s;
	const age = s < 60 ? "just now" : s < 3600 ? `${Math.round(s / 60)} min ago` : s < 86400 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86400)} d ago`;
	// The bridge syncs within seconds of a change and every 15 min regardless.
	const stale = s > 45 * 60 || status.ok === false;
	const failed = status.ok === false && status.error ? ` · last attempt failed: ${status.error}` : "";
	return {text: `Synced ${age}${failed}`, stale};
}

/**
 * Orders rows for display: parents in Reminders' order, each followed by its subtasks. Subtasks whose
 * parent isn't in the result (filtered out) are shown on their own.
 */
export function nestSubtasks(rows: DaybookReminder[]): {row: DaybookReminder; depth: number}[] {
	const present = new Set(rows.map((r) => r.uuid));
	const children = new Map<string, DaybookReminder[]>();
	for (const r of rows) {
		if (r.parent_uuid && present.has(r.parent_uuid)) {
			const list = children.get(r.parent_uuid) ?? [];
			list.push(r);
			children.set(r.parent_uuid, list);
		}
	}
	const out: {row: DaybookReminder; depth: number}[] = [];
	for (const r of rows) {
		if (r.parent_uuid && present.has(r.parent_uuid)) continue;
		out.push({row: r, depth: 0});
		for (const c of children.get(r.uuid) ?? []) out.push({row: c, depth: 1});
	}
	return out;
}
