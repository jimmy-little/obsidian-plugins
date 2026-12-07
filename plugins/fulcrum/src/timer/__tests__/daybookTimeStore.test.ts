import {describe, expect, it} from "vitest";
import {
	DaybookTimeStore,
	entryToBody,
	isEntryUuid,
	rowToEntry,
	type DaybookDeps,
	type DaybookTimeRow,
	type HttpResult,
	type PendingOp,
} from "../daybookTimeStore";
import type {TimeEntry} from "../types";

const ID1 = "11111111-1111-4111-8111-111111111111";
const ID2 = "22222222-2222-4222-8222-222222222222";
const NOTE = "35 Tasks/TaskNotes/Review MR.md";

interface Call {
	method: string;
	url: string;
	body?: unknown;
	auth?: string;
}

function harness(opts: {config?: boolean; initialQueue?: PendingOp[]} = {}) {
	const calls: Call[] = [];
	let saved: PendingOp[] = opts.initialQueue ? structuredClone(opts.initialQueue) : [];
	const timers: Array<{fn: () => void; ms: number; live: boolean}> = [];
	const state = {
		online: true,
		respond: (_c: Call): HttpResult => ({status: 200, json: {}}),
		config: opts.config === false ? null : {url: "https://daybook.example/", token: "tok"},
	};
	const deps: DaybookDeps = {
		request: async (r) => {
			if (!state.online) throw new Error("network down");
			const call: Call = {
				method: r.method,
				url: r.url,
				body: r.body ? JSON.parse(r.body) : undefined,
				auth: r.headers.Authorization,
			};
			calls.push(call);
			return state.respond(call);
		},
		getConfig: () => state.config,
		loadQueue: () => structuredClone(saved),
		saveQueue: (ops) => {
			saved = structuredClone(ops);
		},
		setTimer: (fn, ms) => {
			const t = {fn, ms, live: true};
			timers.push(t);
			return t;
		},
		clearTimer: (h) => {
			(h as {live: boolean}).live = false;
		},
	};
	const store = new DaybookTimeStore(deps);
	return {store, calls, state, timers, saved: () => saved};
}

const entry = (over: Partial<TimeEntry> = {}): TimeEntry => ({
	id: ID1,
	label: "Review MR",
	startTime: Date.parse("2026-12-01T17:00:00Z"),
	endTime: null,
	duration: 0,
	isPaused: false,
	tags: ["work"],
	...over,
});

const settle = () => new Promise((r) => setTimeout(r, 0));

describe("row/entry mapping", () => {
	it("maps a finished row to an entry with its duration", () => {
		const row: DaybookTimeRow = {
			id: ID1,
			note_path: NOTE,
			label: "Review",
			started_at: "2026-12-01T17:00:00.000Z",
			ended_at: "2026-12-01T17:30:00.000Z",
			tags: ["a"],
		};
		expect(rowToEntry(row)).toEqual({
			id: ID1,
			label: "Review",
			startTime: Date.parse("2026-12-01T17:00:00Z"),
			endTime: Date.parse("2026-12-01T17:30:00Z"),
			duration: 30 * 60 * 1000,
			isPaused: false,
			tags: ["a"],
		});
	});

	it("maps a running row (no end) and tolerates null label/tags", () => {
		const e = rowToEntry({id: ID1, note_path: NOTE, label: null, started_at: "2026-12-01T17:00:00Z", ended_at: null, tags: null});
		expect(e.endTime).toBeNull();
		expect(e.duration).toBe(0);
		expect(e.label).toBe("");
		expect(e.tags).toEqual([]);
	});

	it("builds the PUT body with ISO times, null for empty label and open end", () => {
		const b = entryToBody(entry({label: ""}), NOTE);
		expect(b).toEqual({
			started_at: "2026-12-01T17:00:00.000Z",
			ended_at: null,
			label: null,
			note_path: NOTE,
			tags: ["work"],
			source: "fulcrum",
			project_path: null,
		});
		expect(entryToBody(entry(), NOTE, "40 Projects/P.md").project_path).toBe("40 Projects/P.md");
	});

	it("rejects an entry with no start, and non-UUID ids", () => {
		expect(() => entryToBody(entry({startTime: null}), NOTE)).toThrow();
		const h = harness();
		expect(() => h.store.put(entry({id: `${NOTE}-0-123`}), NOTE)).toThrow(/UUID/);
		expect(isEntryUuid(ID1)).toBe(true);
		expect(isEntryUuid("nope")).toBe(false);
	});
});

describe("writes", () => {
	it("PUTs the entry with the bearer token and empties the queue", async () => {
		const h = harness();
		h.store.put(entry(), NOTE);
		await h.store.flush();
		expect(h.calls).toHaveLength(1);
		expect(h.calls[0]).toMatchObject({method: "PUT", url: `https://daybook.example/v1/events/${ID1}`, auth: "Bearer tok"});
		expect((h.calls[0]!.body as {note_path: string}).note_path).toBe(NOTE);
		expect(h.store.pending).toBe(0);
		expect(h.saved()).toEqual([]);
		expect(h.store.status.state).toBe("idle");
	});

	it("collapses repeated writes of one entry into the latest (start, then stop)", async () => {
		const h = harness();
		h.state.online = false;
		h.store.put(entry(), NOTE);
		h.store.put(entry({endTime: Date.parse("2026-12-01T17:30:00Z")}), NOTE);
		expect(h.store.pending).toBe(1);
		await settle(); // the send attempt each put starts has failed by now
		h.state.online = true;
		await h.store.flush();
		expect(h.calls).toHaveLength(1);
		expect((h.calls[0]!.body as {ended_at: string}).ended_at).toBe("2026-12-01T17:30:00.000Z");
	});

	it("keeps writes across a network outage, then sends them in order when it returns", async () => {
		const h = harness();
		h.state.online = false;
		h.store.put(entry({id: ID1}), NOTE);
		h.store.put(entry({id: ID2, startTime: Date.parse("2026-12-01T19:00:00Z")}), NOTE);
		await h.store.flush();
		expect(h.store.status).toEqual({state: "offline", pending: 2});
		expect(h.saved()).toHaveLength(2); // survives a restart
		expect(h.timers.some((t) => t.live)).toBe(true); // a retry is scheduled
		h.state.online = true;
		await h.store.flush();
		expect(h.calls.map((c) => c.url.split("/").pop())).toEqual([ID1, ID2]);
		expect(h.store.pending).toBe(0);
	});

	it("backs off between retries, up to a minute", async () => {
		const h = harness();
		h.state.online = false;
		h.store.put(entry(), NOTE);
		await settle();
		const waits: number[] = [];
		for (let i = 0; i < 8; i++) {
			const t = h.timers.filter((x) => x.live).at(-1)!;
			waits.push(t.ms);
			t.live = false;
			t.fn();
			await settle();
		}
		expect(waits[0]).toBe(2000);
		expect(waits[1]).toBe(4000);
		expect(Math.max(...waits)).toBe(60000);
	});

	it("restores the queue from storage when the plugin restarts", async () => {
		const op: PendingOp = {kind: "put", id: ID1, body: entryToBody(entry(), NOTE)};
		const h = harness({initialQueue: [op]});
		expect(h.store.pending).toBe(1);
		await h.store.flush();
		expect(h.calls).toHaveLength(1);
		expect(h.store.pending).toBe(0);
	});

	it("drops a write the server rejects (4xx) instead of wedging the queue, and keeps going", async () => {
		const h = harness();
		h.state.respond = (c) => ({status: String(c.url).endsWith(ID1) ? 422 : 200, json: {}});
		h.store.put(entry({id: ID1}), NOTE);
		h.store.put(entry({id: ID2}), NOTE);
		await h.store.flush();
		expect(h.calls).toHaveLength(2);
		expect(h.store.pending).toBe(0);
	});

	it("keeps a write on a server error (5xx) and on rate limiting (429)", async () => {
		const h = harness();
		h.state.respond = () => ({status: 503, json: {}});
		h.store.put(entry(), NOTE);
		await h.store.flush();
		expect(h.store.pending).toBe(1);
		expect(h.store.status.state).toBe("offline");
		h.state.respond = () => ({status: 429, json: {}});
		await h.store.flush();
		expect(h.store.pending).toBe(1);
	});

	it("keeps writes and reports a token problem on 401/403, without retrying in a loop", async () => {
		const h = harness();
		h.state.respond = () => ({status: 403, json: {}});
		h.store.put(entry(), NOTE);
		await h.store.flush();
		expect(h.store.status.state).toBe("auth");
		expect(h.store.pending).toBe(1);
		expect(h.timers.filter((t) => t.live)).toHaveLength(0);
	});

	it("sends nothing without a URL and token, but keeps the writes", async () => {
		const h = harness({config: false});
		h.store.put(entry(), NOTE);
		await h.store.flush();
		expect(h.calls).toHaveLength(0);
		expect(h.store.status).toEqual({state: "unconfigured", pending: 1});
	});

	it("turns an unsent put plus a delete into just the delete", async () => {
		const h = harness();
		h.state.online = false;
		h.store.put(entry(), NOTE);
		h.store.remove(ID1);
		expect(h.saved()).toEqual([{kind: "delete", id: ID1}]);
		await settle();
		h.state.online = true;
		await h.store.flush();
		expect(h.calls.map((c) => c.method)).toEqual(["DELETE"]);
	});
});

describe("reads", () => {
	const row = (id: string, start: string, end: string | null): DaybookTimeRow => ({
		id,
		note_path: NOTE,
		label: "x",
		started_at: start,
		ended_at: end,
		tags: [],
	});

	it("lists a note's entries oldest first and URL-encodes the path", async () => {
		const h = harness();
		h.state.respond = () => ({
			status: 200,
			json: [row(ID2, "2026-12-01T19:00:00Z", "2026-12-01T19:10:00Z"), row(ID1, "2026-12-01T17:00:00Z", "2026-12-01T17:10:00Z")],
		});
		const list = await h.store.listForNote(NOTE);
		expect(list.map((e) => e.id)).toEqual([ID1, ID2]);
		expect(h.calls[0]!.url).toContain(`note_path=${encodeURIComponent(NOTE)}`);
	});

	it("shows this device's unsent edits on top of the server's answer", async () => {
		const h = harness();
		h.state.respond = () => ({status: 200, json: [row(ID1, "2026-12-01T17:00:00Z", null)]});
		await h.store.listForNote(NOTE); // primes the cache
		h.state.online = false;
		h.store.put(entry({id: ID1, endTime: Date.parse("2026-12-01T17:30:00Z")}), NOTE); // stopped while offline
		h.store.put(entry({id: ID2, startTime: Date.parse("2026-12-01T18:00:00Z")}), NOTE); // a new start
		const list = await h.store.listForNote(NOTE);
		expect(list.find((e) => e.id === ID1)!.endTime).toBe(Date.parse("2026-12-01T17:30:00Z"));
		expect(list.find((e) => e.id === ID2)!.endTime).toBeNull();
	});

	it("falls back to the last good answer when the server is unreachable", async () => {
		const h = harness();
		h.state.respond = () => ({status: 200, json: [row(ID1, "2026-12-01T17:00:00Z", "2026-12-01T17:10:00Z")]});
		await h.store.listForNote(NOTE);
		h.state.online = false;
		expect((await h.store.listForNote(NOTE)).map((e) => e.id)).toEqual([ID1]);
		expect(h.store.status.state).toBe("offline");
	});

	it("hides an entry deleted here before the server has heard", async () => {
		const h = harness();
		h.state.respond = () => ({status: 200, json: [row(ID1, "2026-12-01T17:00:00Z", "2026-12-01T17:10:00Z")]});
		await h.store.listForNote(NOTE);
		h.state.online = false;
		h.store.remove(ID1);
		expect(await h.store.listForNote(NOTE)).toEqual([]);
	});

	it("lists running timers, including one started here and not yet sent, minus one stopped here", async () => {
		const h = harness();
		h.state.respond = () => ({status: 200, json: [row(ID1, "2026-12-01T17:00:00Z", null)]});
		h.state.online = false;
		h.store.put(entry({id: ID2, startTime: Date.parse("2026-12-01T18:00:00Z")}), NOTE); // started offline
		h.store.put(entry({id: ID1, endTime: Date.parse("2026-12-01T17:30:00Z")}), NOTE); // stopped offline
		h.state.online = true;
		h.state.respond = () => ({status: 200, json: [row(ID1, "2026-12-01T17:00:00Z", null)]});
		// make the queue not drain during this read so the overlay is what's tested
		h.state.config = {url: "https://daybook.example", token: "tok"};
		const running = await h.store.listRunning();
		expect(running.map((r) => r.entry.id).sort()).toEqual([ID2]);
	});

	it("passes the dates to the server and keeps only entries inside the range", async () => {
		const h = harness();
		h.state.respond = () => ({status: 200, json: [row(ID1, "2026-12-01T17:00:00Z", "2026-12-01T17:10:00Z")]});
		const list = await h.store.listRange("2026-11-01", "2026-12-31");
		expect(list).toHaveLength(1);
		expect(h.calls[0]!.url).toContain("from=2026-11-01&to=2026-12-31");
	});
});
