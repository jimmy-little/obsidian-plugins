/**
 * Time entries on the Daybook server (the `timerBackend: "daybook"` store).
 *
 * Reads are `GET /v1/time-entries`; writes are idempotent `PUT /v1/events/:id` (the whole row, keyed by
 * a client-made UUID) and `DELETE /v1/events/:id` (soft delete). Writes go through a persistent queue,
 * so a timer started while the server is unreachable (home Mac asleep, Funnel down) keeps working and
 * drains later; reads overlay the queue, so the UI shows its own edits before the server acknowledges them.
 *
 * No Obsidian imports: the network, config, storage and clock are injected, so this runs under vitest.
 */
import type {TimeEntry} from "./types";

/** A row of `GET /v1/time-entries`. */
export interface DaybookTimeRow {
	id: string;
	note_path: string | null;
	label: string | null;
	started_at: string;
	ended_at: string | null;
	tags?: string[] | null;
	/** Vault path of the project note the time counts toward. */
	project_path?: string | null;
	/** Apple Reminder the time was on (uppercase UUID), when it was on a reminder. */
	reminder_uuid?: string | null;
}

/**
 * Entries are grouped by a key: the note's vault path, or `r:<UUID>` for time on an Apple Reminder (no
 * note). A row with both counts as the note's.
 */
export const REMINDER_KEY_PREFIX = "r:";
export const reminderTimerKey = (uuid: string) => `${REMINDER_KEY_PREFIX}${uuid.toUpperCase()}`;
export const isReminderTimerKey = (key: string) => key.startsWith(REMINDER_KEY_PREFIX);
export const reminderUuidFromKey = (key: string) => (isReminderTimerKey(key) ? key.slice(REMINDER_KEY_PREFIX.length) : null);

/** The grouping key of a server row, or null for rows that belong to neither (phone activities). */
export function rowKey(row: Pick<DaybookTimeRow, "note_path" | "reminder_uuid"> & {project_path?: string | null}): string | null {
	if (row.note_path) return row.note_path;
	if (row.reminder_uuid) return reminderTimerKey(row.reminder_uuid);
	// A write from another Daybook client (stopping a timer there) can replace the row without its
	// note_path. A reminder's time is logged on its project note, so the project is where it belongs.
	return row.project_path || null;
}

export interface DaybookConfig {
	/** e.g. https://tiki-mac-2.tail30e2cc.ts.net (no trailing slash needed). */
	url: string;
	token: string;
}

export interface HttpResult {
	status: number;
	json: unknown;
}

export interface DaybookDeps {
	/** Performs the request. Must resolve for any HTTP status and reject only on a network failure. */
	request(opts: {
		url: string;
		method: "GET" | "PUT" | "DELETE";
		headers: Record<string, string>;
		body?: string;
	}): Promise<HttpResult>;
	/** Null when the URL or token isn't set up (nothing is sent; writes stay queued). */
	getConfig(): DaybookConfig | null;
	/** Per-device storage for the queue (not synced between machines). */
	loadQueue(): PendingOp[];
	saveQueue(ops: PendingOp[]): void;
	now?(): number;
	/** Test hook; defaults to window/global setTimeout. */
	setTimer?(fn: () => void, ms: number): unknown;
	clearTimer?(handle: unknown): void;
}

export type PendingOp =
	| {kind: "put"; id: string; body: PutBody}
	| {kind: "delete"; id: string};

export interface PutBody {
	started_at: string;
	ended_at: string | null;
	label: string | null;
	/** Null for time on a reminder (then `reminder_uuid` is set). */
	note_path: string | null;
	reminder_uuid?: string | null;
	tags: string[];
	source: string;
	/** Vault path of the project note; null when the note has none (the server then keeps what it has). */
	project_path: string | null;
}

export type StoreStatus =
	| {state: "idle"}
	| {state: "syncing"; pending: number}
	| {state: "offline"; pending: number}
	| {state: "unconfigured"; pending: number}
	| {state: "auth"; pending: number};

const SOURCE = "fulcrum";
const MIN_RETRY_MS = 2_000;
const MAX_RETRY_MS = 60_000;

const iso = (ms: number) => new Date(ms).toISOString();

/** Server row → the entry shape the timer UI already uses. */
export function rowToEntry(row: DaybookTimeRow): TimeEntry {
	const startTime = Date.parse(row.started_at);
	const endTime = row.ended_at ? Date.parse(row.ended_at) : null;
	return {
		id: row.id,
		label: row.label ?? "",
		startTime: Number.isFinite(startTime) ? startTime : null,
		endTime: endTime != null && Number.isFinite(endTime) ? endTime : null,
		duration: endTime != null && Number.isFinite(endTime) && Number.isFinite(startTime) ? Math.max(0, endTime - startTime) : 0,
		isPaused: false,
		tags: Array.isArray(row.tags) ? row.tags : [],
	};
}

export function entryToBody(entry: TimeEntry, key: string, projectPath: string | null = null): PutBody {
	if (entry.startTime == null) throw new Error("a time entry needs a start time");
	const reminder = reminderUuidFromKey(key);
	return {
		started_at: iso(entry.startTime),
		ended_at: entry.endTime == null ? null : iso(entry.endTime),
		label: entry.label ? entry.label : null,
		note_path: reminder ? null : key,
		...(reminder ? {reminder_uuid: reminder} : {}),
		tags: entry.tags ?? [],
		source: SOURCE,
		project_path: projectPath,
	};
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export const isEntryUuid = (id: string) => UUID.test(id);

/** A fresh id for a new time entry (the server keys rows by UUID). */
export const newTimerEntryId = (): string => globalThis.crypto.randomUUID();

export class DaybookTimeStore {
	private queue: PendingOp[];
	private flushing: Promise<void> | null = null;
	private retryHandle: unknown = null;
	private retryMs = MIN_RETRY_MS;
	private current: StoreStatus = {state: "idle"};
	private listeners = new Set<(s: StoreStatus) => void>();
	/** Last good answer per note path, for reads while the server is unreachable. */
	private noteCache = new Map<string, TimeEntry[]>();

	constructor(private readonly deps: DaybookDeps) {
		this.queue = deps.loadQueue();
		if (this.queue.length) this.setStatus({state: "offline", pending: this.queue.length});
	}

	get status(): StoreStatus {
		return this.current;
	}

	get pending(): number {
		return this.queue.length;
	}

	onStatus(cb: (s: StoreStatus) => void): () => void {
		this.listeners.add(cb);
		return () => this.listeners.delete(cb);
	}

	// ── Writes ────────────────────────────────────────────────────────────────

	/** Create or replace one entry (start, stop, edit, ± minutes). Never throws; the queue retries. */
	put(entry: TimeEntry, notePath: string, projectPath: string | null = null): void {
		if (!isEntryUuid(entry.id)) throw new Error(`time entry id must be a UUID, got "${entry.id}"`);
		const body = entryToBody(entry, notePath, projectPath);
		// A newer write for the same entry replaces an unsent one.
		this.queue = this.queue.filter((op) => !(op.kind === "put" && op.id === entry.id));
		this.queue.push({kind: "put", id: entry.id, body});
		this.persist();
		this.kick();
	}

	/**
	 * Delete one entry. If its put was never sent the pair collapses to a delete anyway, which is a no-op
	 * server-side when the put never arrived and the right thing when it did but the reply was lost.
	 */
	remove(id: string): void {
		this.queue = this.queue.filter((op) => op.id !== id);
		this.queue.push({kind: "delete", id});
		this.persist();
		this.kick();
	}

	/** Send everything queued, in order. Resolves when the queue is empty or the server can't be reached. */
	flush(): Promise<void> {
		if (this.flushing) return this.flushing;
		this.flushing = this.drain().finally(() => {
			this.flushing = null;
		});
		return this.flushing;
	}

	/** Cancel the retry timer (plugin unload). The queue stays on disk for next time. */
	dispose(): void {
		if (this.retryHandle != null) this.clear(this.retryHandle);
		this.retryHandle = null;
	}

	// ── Reads ─────────────────────────────────────────────────────────────────

	/** Every entry on one note, oldest first, with unsent edits applied. */
	async listForNote(notePath: string): Promise<TimeEntry[]> {
		const rows = await this.get<DaybookTimeRow[]>(`/v1/time-entries?note_path=${encodeURIComponent(notePath)}&limit=2000`);
		if (rows) {
			const entries = rows.map(rowToEntry);
			this.noteCache.set(notePath, entries);
		}
		const base = this.noteCache.get(notePath) ?? [];
		return this.overlay(base, notePath).sort((a, b) => (a.startTime ?? 0) - (b.startTime ?? 0));
	}

	/** Timers running anywhere, with their notes (this device's unsent starts and stops included). */
	async listRunning(): Promise<Array<{notePath: string; entry: TimeEntry}>> {
		const rows = (await this.get<DaybookTimeRow[]>(`/v1/time-entries?running=true&limit=200`)) ?? [];
		const byId = new Map<string, {notePath: string; entry: TimeEntry}>();
		for (const r of rows) {
			const key = rowKey(r);
			if (key) byId.set(r.id, {notePath: key, entry: rowToEntry(r)});
		}
		for (const op of this.queue) {
			if (op.kind === "delete") byId.delete(op.id);
			else if (op.body.ended_at == null) byId.set(op.id, {notePath: bodyKey(op.body), entry: this.bodyToEntry(op.id, op.body)});
			else byId.delete(op.id);
		}
		return [...byId.values()];
	}

	/**
	 * Every entry on every note (the whole history is a few hundred rows a year), with unsent edits applied.
	 * Null when the server can't be reached, so callers keep what they have instead of showing nothing.
	 */
	async listAll(): Promise<Array<{notePath: string; entry: TimeEntry; projectPath?: string | null}> | null> {
		const rows = await this.get<DaybookTimeRow[]>(`/v1/time-entries?limit=2000`);
		if (!rows) return null;
		const byId = new Map<string, {notePath: string; entry: TimeEntry; projectPath?: string | null}>();
		for (const r of rows) {
			const key = rowKey(r);
			if (key) byId.set(r.id, {notePath: key, entry: rowToEntry(r), projectPath: r.project_path ?? null});
			else if (r.label) console.warn("Fulcrum: time entry has no note, reminder or project, so it isn't shown", r);
		}
		for (const op of this.queue) {
			if (op.kind === "delete") byId.delete(op.id);
			else byId.set(op.id, {notePath: bodyKey(op.body), entry: this.bodyToEntry(op.id, op.body), projectPath: op.body.project_path});
		}
		return [...byId.values()];
	}

	/** Entries that started in a local date range (inclusive YYYY-MM-DD), across all notes. */
	async listRange(from: string, to: string): Promise<Array<{notePath: string; entry: TimeEntry}>> {
		const rows =
			(await this.get<DaybookTimeRow[]>(`/v1/time-entries?from=${from}&to=${to}&limit=2000`)) ?? [];
		const byId = new Map<string, {notePath: string; entry: TimeEntry}>();
		for (const r of rows) {
			const key = rowKey(r);
			if (key) byId.set(r.id, {notePath: key, entry: rowToEntry(r)});
		}
		for (const op of this.queue) {
			if (op.kind === "delete") byId.delete(op.id);
			else byId.set(op.id, {notePath: bodyKey(op.body), entry: this.bodyToEntry(op.id, op.body)});
		}
		return [...byId.values()].filter(({entry}) => {
			if (entry.startTime == null) return false;
			const d = localDate(entry.startTime);
			return d >= from && d <= to;
		});
	}

	// ── Internals ─────────────────────────────────────────────────────────────

	private overlay(base: TimeEntry[], notePath: string): TimeEntry[] {
		const byId = new Map(base.map((e) => [e.id, e]));
		for (const op of this.queue) {
			if (op.kind === "delete") byId.delete(op.id);
			else if (bodyKey(op.body) === notePath) byId.set(op.id, this.bodyToEntry(op.id, op.body));
		}
		return [...byId.values()];
	}

	private bodyToEntry(id: string, b: PutBody): TimeEntry {
		return rowToEntry({id, note_path: b.note_path, label: b.label, started_at: b.started_at, ended_at: b.ended_at, tags: b.tags});
	}

	/** GET, returning null (not throwing) when the server can't be reached or says no. */
	private async get<T>(path: string): Promise<T | null> {
		const cfg = this.deps.getConfig();
		if (!cfg) return null;
		try {
			const res = await this.deps.request({url: join(cfg.url, path), method: "GET", headers: auth(cfg)});
			if (res.status === 401 || res.status === 403) {
				this.setStatus({state: "auth", pending: this.queue.length});
				return null;
			}
			if (res.status >= 200 && res.status < 300) {
				if (this.current.state === "offline" || this.current.state === "auth") this.refreshStatus();
				return res.json as T;
			}
		} catch {
			this.setStatus({state: "offline", pending: this.queue.length});
		}
		return null;
	}

	private async drain(): Promise<void> {
		const cfg = this.deps.getConfig();
		if (!this.queue.length) return this.setStatus({state: "idle"});
		if (!cfg) return this.setStatus({state: "unconfigured", pending: this.queue.length});
		this.setStatus({state: "syncing", pending: this.queue.length});
		while (this.queue.length) {
			const op = this.queue[0]!;
			let res: HttpResult;
			try {
				res =
					op.kind === "put"
						? await this.deps.request({
								url: join(cfg.url, `/v1/events/${op.id}`),
								method: "PUT",
								headers: {...auth(cfg), "Content-Type": "application/json"},
								body: JSON.stringify(op.body),
							})
						: await this.deps.request({url: join(cfg.url, `/v1/events/${op.id}`), method: "DELETE", headers: auth(cfg)});
			} catch {
				// Network failure: keep everything, retry with backoff.
				this.setStatus({state: "offline", pending: this.queue.length});
				return this.scheduleRetry();
			}
			if (res.status === 401 || res.status === 403) {
				this.setStatus({state: "auth", pending: this.queue.length});
				return; // no retry loop on a bad token; it clears on the next successful read/write after the fix
			}
			if (res.status === 429 || res.status >= 500) {
				this.setStatus({state: "offline", pending: this.queue.length});
				return this.scheduleRetry();
			}
			if (res.status >= 400) {
				// The server will never accept this as sent (invalid body, unknown route): drop it, don't wedge the queue.
				console.error(`Fulcrum: dropping a time-entry write the server rejected (HTTP ${res.status})`, op);
			}
			this.queue.shift();
			this.persist();
			this.retryMs = MIN_RETRY_MS;
		}
		this.setStatus({state: "idle"});
	}

	private kick(): void {
		if (this.retryHandle != null) {
			this.clear(this.retryHandle);
			this.retryHandle = null;
		}
		void this.flush();
	}

	private scheduleRetry(): void {
		if (this.retryHandle != null) return;
		const wait = this.retryMs;
		this.retryMs = Math.min(this.retryMs * 2, MAX_RETRY_MS);
		this.retryHandle = this.timer(() => {
			this.retryHandle = null;
			void this.flush();
		}, wait);
	}

	private refreshStatus(): void {
		this.setStatus(this.queue.length ? {state: "offline", pending: this.queue.length} : {state: "idle"});
		if (this.queue.length) void this.flush();
	}

	private persist(): void {
		this.deps.saveQueue(this.queue);
		if (this.current.state === "idle" && this.queue.length) this.setStatus({state: "syncing", pending: this.queue.length});
	}

	private setStatus(s: StoreStatus): void {
		this.current = s;
		for (const cb of this.listeners) cb(s);
	}

	private timer(fn: () => void, ms: number): unknown {
		return this.deps.setTimer ? this.deps.setTimer(fn, ms) : setTimeout(fn, ms);
	}

	private clear(handle: unknown): void {
		if (this.deps.clearTimer) this.deps.clearTimer(handle);
		else clearTimeout(handle as ReturnType<typeof setTimeout>);
	}
}

const bodyKey = (b: PutBody): string => b.note_path ?? reminderTimerKey(b.reminder_uuid ?? "");

const auth = (cfg: DaybookConfig) => ({Authorization: `Bearer ${cfg.token}`});
const join = (base: string, path: string) => `${base.replace(/\/+$/, "")}${path}`;

function localDate(ms: number): string {
	const d = new Date(ms);
	const m = String(d.getMonth() + 1).padStart(2, "0");
	const day = String(d.getDate()).padStart(2, "0");
	return `${d.getFullYear()}-${m}-${day}`;
}
