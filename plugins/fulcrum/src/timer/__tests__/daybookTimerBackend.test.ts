import {describe, expect, it} from "vitest";
import {DaybookTimeStore, type DaybookDeps, type DaybookTimeRow, type HttpResult, type PendingOp} from "../daybookTimeStore";
import {DaybookTimerBackend} from "../daybookTimerBackend";
import {TimerControl} from "../timerControl";
import {readTimerEntriesFromFm, setTimerEntryProvider} from "../../fulcrum/utils/timerEntries";
import {DEFAULT_TIMER_SETTINGS} from "../settings";
import type {TimeEntry} from "../types";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const N1 = "35 Tasks/TaskNotes/One.md";
const N2 = "30 Work/Meetings/Two.md";

const row = (id: string, note: string, start: string, end: string | null, label = "x"): DaybookTimeRow => ({
	id, note_path: note, label, started_at: start, ended_at: end, tags: [],
});

function setup(initial: DaybookTimeRow[], projectFor?: (path: string) => string | null) {
	let rows = initial;
	let online = true;
	let saved: PendingOp[] = [];
	const requests: string[] = [];
	const deps: DaybookDeps = {
		request: async (r): Promise<HttpResult> => {
			if (!online) throw new Error("down");
			requests.push(`${r.method} ${r.url}`);
			if (r.method === "GET") {
				const u = new URL(r.url);
				let out = rows;
				if (u.searchParams.get("running") === "true") out = rows.filter((x) => x.ended_at == null);
				return {status: 200, json: out};
			}
			return {status: 200, json: {}};
		},
		getConfig: () => ({url: "https://d.example", token: "t"}),
		loadQueue: () => structuredClone(saved),
		saveQueue: (o) => { saved = structuredClone(o); },
		setTimer: () => ({}),
		clearTimer: () => {},
	};
	const store = new DaybookTimeStore(deps);
	const changes: string[][] = [];
	const sources: string[] = [];
	let t = 1_000_000;
	const backend = new DaybookTimerBackend(store, (p, src) => { changes.push(p); sources.push(src); }, () => t, projectFor);
	return {
		backend, store, changes, sources, requests, saved: () => saved,
		setRows: (r: DaybookTimeRow[]) => { rows = r; },
		setOnline: (v: boolean) => { online = v; },
		advance: (ms: number) => { t += ms; },
	};
}

const entry = (over: Partial<TimeEntry> = {}): TimeEntry => ({
	id: C, label: "new", startTime: Date.parse("2026-12-02T10:00:00Z"), endTime: null, duration: 0, isPaused: false, tags: [], ...over,
});

describe("DaybookTimerBackend reads", () => {
	it("loads everything once, grouped by note, oldest first, and reports every path", async () => {
		const h = setup([
			row(B, N1, "2026-12-01T19:00:00Z", "2026-12-01T19:10:00Z"),
			row(A, N1, "2026-12-01T17:00:00Z", "2026-12-01T17:10:00Z"),
			row(C, N2, "2026-12-01T20:00:00Z", "2026-12-01T20:15:00Z"),
		]);
		await h.backend.ensureLoaded();
		expect(h.backend.entriesFor(N1).map((e) => e.id)).toEqual([A, B]);
		expect(h.backend.entriesFor(N2)).toHaveLength(1);
		expect(h.backend.paths().sort()).toEqual([N2, N1].sort());
		expect(h.changes).toHaveLength(1);
		expect(h.changes[0]!.sort()).toEqual([N2, N1].sort());
		await h.backend.ensureLoaded(); // already loaded: no second request
		expect(h.requests.filter((r) => r.startsWith("GET"))).toHaveLength(1);
	});

	it("keeps what it has when the server can't be reached, and retries the first load later", async () => {
		const h = setup([row(A, N1, "2026-12-01T17:00:00Z", "2026-12-01T17:10:00Z")]);
		h.setOnline(false);
		await h.backend.ensureLoaded();
		expect(h.backend.paths()).toEqual([]);
		await h.backend.ensureLoaded(); // too soon: doesn't hammer the server
		h.advance(20_000);
		h.setOnline(true);
		await h.backend.ensureLoaded();
		expect(h.backend.entriesFor(N1)).toHaveLength(1);
	});

	it("poll: a timer started on another device triggers a reload and reports just that note", async () => {
		const h = setup([row(A, N1, "2026-12-01T17:00:00Z", "2026-12-01T17:10:00Z")]);
		await h.backend.ensureLoaded();
		h.changes.length = 0;
		h.setRows([row(A, N1, "2026-12-01T17:00:00Z", "2026-12-01T17:10:00Z"), row(B, N2, "2026-12-02T09:00:00Z", null)]);
		await h.backend.refreshRunning();
		expect(h.backend.entriesFor(N2).map((e) => e.endTime)).toEqual([null]);
		expect(h.changes).toEqual([[N2]]);
		expect(h.sources.at(-1)).toBe("remote");
	});

	it("poll: a timer stopped elsewhere picks up its end time", async () => {
		const h = setup([row(A, N1, "2026-12-01T17:00:00Z", null)]);
		await h.backend.ensureLoaded();
		h.setRows([row(A, N1, "2026-12-01T17:00:00Z", "2026-12-01T17:30:00Z")]);
		await h.backend.refreshRunning();
		expect(h.backend.entriesFor(N1)[0]!.endTime).toBe(Date.parse("2026-12-01T17:30:00Z"));
	});

	it("poll with nothing changed makes a single small request, not a full reload", async () => {
		const h = setup([row(A, N1, "2026-12-01T17:00:00Z", null)]);
		await h.backend.ensureLoaded();
		h.requests.length = 0;
		await h.backend.refreshRunning();
		expect(h.requests).toHaveLength(1);
		expect(h.requests[0]).toContain("running=true");
	});

	it("keeps one running timer per note, the latest, like the frontmatter reader did", async () => {
		const h = setup([row(A, N1, "2026-12-01T17:00:00Z", null), row(B, N1, "2026-12-01T18:00:00Z", null)]);
		await h.backend.ensureLoaded();
		expect(h.backend.entriesFor(N1).map((e) => e.id)).toEqual([B]);
	});
});

describe("DaybookTimerBackend local edits", () => {
	it("shows a started timer at once, queues the write, and reports the note", async () => {
		const h = setup([]);
		await h.backend.ensureLoaded();
		h.changes.length = 0;
		h.setOnline(false);
		h.backend.saveEntry(N1, entry());
		expect(h.backend.entriesFor(N1).map((e) => e.id)).toEqual([C]);
		expect(h.store.pending).toBe(1);
		expect(h.changes).toEqual([[N1]]);
		expect(h.sources.at(-1)).toBe("local");
	});

	it("replaces an entry in place when stopped, and removes it when deleted", async () => {
		const h = setup([]);
		await h.backend.ensureLoaded();
		h.setOnline(false);
		h.backend.saveEntry(N1, entry());
		h.backend.saveEntry(N1, entry({endTime: Date.parse("2026-12-02T10:30:00Z")}));
		expect(h.backend.entriesFor(N1)).toHaveLength(1);
		expect(h.backend.entriesFor(N1)[0]!.endTime).toBe(Date.parse("2026-12-02T10:30:00Z"));
		h.backend.deleteEntry(N1, C);
		expect(h.backend.entriesFor(N1)).toEqual([]);
		expect(h.backend.paths()).toEqual([]);
	});
});

describe("entry provider hook", () => {
	it("returns the in-memory entries instead of parsing frontmatter, then restores normal parsing", async () => {
		const h = setup([row(A, N1, "2026-12-01T17:00:00Z", "2026-12-01T17:10:00Z")]);
		await h.backend.ensureLoaded();
		setTimerEntryProvider((p) => h.backend.entriesFor(p));
		try {
			const fm = {timeEntries: [{description: "from note", startTime: "2026-01-01T10:00:00", endTime: "2026-01-01T11:00:00"}]};
			expect(readTimerEntriesFromFm(fm, DEFAULT_TIMER_SETTINGS, N1).map((e) => e.id)).toEqual([A]);
			expect(readTimerEntriesFromFm(fm, DEFAULT_TIMER_SETTINGS, "Unknown.md")).toEqual([]);
			expect(readTimerEntriesFromFm(fm, DEFAULT_TIMER_SETTINGS)).toHaveLength(1); // no path: unchanged
		} finally {
			setTimerEntryProvider(null);
		}
		const fm2 = {timeEntries: [{description: "from note", startTime: "2026-01-01T10:00:00", endTime: "2026-01-01T11:00:00"}]};
		expect(readTimerEntriesFromFm(fm2, DEFAULT_TIMER_SETTINGS, N1)[0]!.label).toBe("from note");
	});
});

describe("DaybookTimerBackend.syncNote", () => {
	it("sends a new entry, skips an unchanged one, sends an edited one", async () => {
		const h = setup([row(A, N1, "2026-12-01T17:00:00Z", "2026-12-01T17:10:00Z", "old")]);
		await h.backend.ensureLoaded();
		h.setOnline(false);
		const unchanged = {...h.backend.entriesFor(N1)[0]!};
		h.backend.syncNote(N1, [unchanged]);
		expect(h.store.pending).toBe(0);
		h.backend.syncNote(N1, [{...unchanged, label: "renamed"}, entry({id: C})]);
		expect(h.store.pending).toBe(2);
		expect(h.backend.entriesFor(N1).map((e) => e.label).sort()).toEqual(["new", "renamed"]);
	});

	it("deletes entries that are gone from the working copy", async () => {
		const h = setup([
			row(A, N1, "2026-12-01T17:00:00Z", "2026-12-01T17:10:00Z"),
			row(B, N1, "2026-12-01T18:00:00Z", "2026-12-01T18:10:00Z"),
		]);
		await h.backend.ensureLoaded();
		h.setOnline(false);
		const [a] = h.backend.entriesFor(N1);
		h.backend.syncNote(N1, [{...a!}]);
		expect(h.backend.entriesFor(N1).map((e) => e.id)).toEqual([A]);
		expect(h.store.pending).toBe(1); // one delete
	});

	it("gives a legacy path-index-time id a UUID, in place, and ignores entries with no start", async () => {
		const h = setup([]);
		await h.backend.ensureLoaded();
		h.setOnline(false);
		const legacy = entry({id: `${N1}-0-1700000000000`});
		const placeholder = entry({id: `${N1}-1-nostart`, startTime: null});
		h.backend.syncNote(N1, [legacy, placeholder]);
		expect(legacy.id).toMatch(/^[0-9a-f-]{36}$/);
		expect(h.backend.entriesFor(N1).map((e) => e.id)).toEqual([legacy.id]);
		expect(h.store.pending).toBe(1);
	});

	it("a stop is one write that replaces the unsent start", async () => {
		const h = setup([]);
		await h.backend.ensureLoaded();
		h.setOnline(false);
		const e = entry();
		h.backend.syncNote(N1, [e]);
		h.backend.syncNote(N1, [{...e, endTime: Date.parse("2026-12-02T10:30:00Z"), duration: 1_800_000}]);
		expect(h.store.pending).toBe(1);
		expect(h.backend.entriesFor(N1)[0]!.endTime).toBe(Date.parse("2026-12-02T10:30:00Z"));
	});
});

describe("DaybookTimerBackend projects", () => {
	it("sends the note's project with every write, and null when it has none", async () => {
		const h = setup([], (path) => (path === N1 ? "40 Projects/P/P.md" : null));
		h.setOnline(false); // keep the writes queued so they can be inspected
		await h.backend.ensureLoaded();
		h.backend.saveEntry(N1, entry({id: A}));
		h.backend.saveEntry(N2, entry({id: B}));
		const bodies = Object.fromEntries(
			h.saved().flatMap((op) => (op.kind === "put" ? [[op.id, op.body.project_path]] : [])),
		);
		expect(bodies).toEqual({[A]: "40 Projects/P/P.md", [B]: null});
	});
});

describe("DaybookTimerBackend one timer at a time", () => {
	it("starting a timer ends the running one at the new start, on any note or reminder", async () => {
		const h = setup([row(A, N1, "2026-12-02T09:00:00Z", null)]);
		h.setOnline(false);
		await h.backend.ensureLoaded();
		h.setOnline(true);
		await h.backend.refreshAll();
		h.setOnline(false);
		const start = Date.parse("2026-12-02T10:00:00Z");
		h.backend.saveEntry("r:ABC", entry({id: B, startTime: start}));
		expect(h.backend.entriesFor(N1)[0]!.endTime).toBe(start);
		expect(h.backend.running().map((r) => r.key)).toEqual(["r:ABC"]);
		expect(h.sources.at(-1)).toBe("remote");
		expect(h.changes.at(-1)).toEqual([N1]);
		const body = h.saved().find((op) => op.kind === "put" && op.id === B);
		expect(body && body.kind === "put" && body.body.reminder_uuid).toBe("ABC");
		expect(body && body.kind === "put" && body.body.note_path).toBeNull();
	});

	it("a backdated start under a newer running timer ends where the newer one began", async () => {
		const h = setup([row(A, N1, "2026-12-02T10:00:00Z", null)]);
		await h.backend.ensureLoaded();
		h.setOnline(false);
		h.backend.saveEntry(N2, entry({id: B, startTime: Date.parse("2026-12-02T09:00:00Z")}));
		expect(h.backend.entriesFor(N2)[0]!.endTime).toBe(Date.parse("2026-12-02T10:00:00Z"));
		expect(h.backend.running().map((r) => r.entry.id)).toEqual([A]);
	});

	it("stopping or editing a running timer doesn't touch others", async () => {
		const h = setup([row(A, N1, "2026-12-02T09:00:00Z", null), row(B, N2, "2026-12-02T08:00:00Z", "2026-12-02T08:30:00Z")]);
		await h.backend.ensureLoaded();
		h.setOnline(false);
		const e = h.backend.entriesFor(N1)[0]!;
		h.backend.saveEntry(N1, {...e, label: "renamed"});
		expect(h.backend.running().map((r) => r.entry.id)).toEqual([A]);
		expect(h.backend.entriesFor(N2)[0]!.endTime).toBe(Date.parse("2026-12-02T08:30:00Z"));
	});
});

describe("TimerControl", () => {
	const at = (iso: string) => Date.parse(iso);
	async function control(rows: DaybookTimeRow[], now: number) {
		const h = setup(rows);
		await h.backend.ensureLoaded();
		h.setOnline(false);
		const projects: Array<[string, string | null]> = [];
		let t = now;
		const c = new TimerControl(h.backend, (k, p) => projects.push([k, p]), () => t);
		return {h, c, projects, setNow: (ms: number) => { t = ms; }};
	}

	it("start ends the running timer, and remembers a reminder's project", async () => {
		const {h, c, projects} = await control([row(A, N1, "2026-12-02T09:00:00Z", null)], at("2026-12-02T10:00:00Z"));
		c.start({key: "r:ABC", label: "Call vendor", projectPath: "40 Projects/P.md"});
		expect(c.current()?.key).toBe("r:ABC");
		expect(c.current()?.entry.label).toBe("Call vendor");
		expect(h.backend.entriesFor(N1)[0]!.endTime).toBe(at("2026-12-02T10:00:00Z"));
		expect(projects).toEqual([["r:ABC", "40 Projects/P.md"]]);
		const put = h.saved().find((op) => op.kind === "put" && op.body.reminder_uuid === "ABC");
		expect(put?.kind === "put" && put.body.project_path).toBe("40 Projects/P.md");
	});

	it("toggle stops the running target; starting it again while running does nothing", async () => {
		const {c, setNow} = await control([], at("2026-12-02T10:00:00Z"));
		c.start({key: N1, label: "One"});
		c.start({key: N1, label: "One"});
		expect(c.current()?.entry.startTime).toBe(at("2026-12-02T10:00:00Z"));
		setNow(at("2026-12-02T10:30:00Z"));
		c.toggle({key: N1, label: "One"});
		expect(c.current()).toBeNull();
	});

	it("setStart moves the start back, but not into the future or over the previous entry", async () => {
		const {c} = await control(
			[row(A, N1, "2026-12-02T08:00:00Z", "2026-12-02T09:00:00Z"), row(B, N1, "2026-12-02T09:30:00Z", null)],
			at("2026-12-02T10:00:00Z"),
		);
		c.setStart(N1, B, at("2026-12-02T09:20:00Z"));
		expect(c.current()?.entry.startTime).toBe(at("2026-12-02T09:20:00Z"));
		c.setStart(N1, B, at("2026-12-02T08:30:00Z"));
		expect(c.current()?.entry.startTime).toBe(at("2026-12-02T09:00:00Z"));
		c.setStart(N1, B, at("2026-12-02T11:00:00Z"));
		expect(c.current()?.entry.startTime).toBe(at("2026-12-02T10:00:00Z"));
	});

	it("recent lists other targets newest first", async () => {
		const {c} = await control(
			[
				row(A, N1, "2026-12-01T08:00:00Z", "2026-12-01T09:00:00Z", "one"),
				row(B, N2, "2026-12-02T08:00:00Z", "2026-12-02T09:00:00Z", "two"),
				row(C, "30 Work/Three.md", "2026-12-02T09:30:00Z", null, "three"),
			],
			at("2026-12-02T10:00:00Z"),
		);
		expect(c.recent().map((r) => r.label)).toEqual(["two", "one"]);
	});

	it("save edits or adds entries and rejects bad times; remove deletes", async () => {
		const {h, c} = await control([row(A, N1, "2026-12-02T08:00:00Z", "2026-12-02T09:00:00Z", "one")], at("2026-12-02T10:00:00Z"));
		c.save(N1, {id: A, label: "renamed", startTime: at("2026-12-02T08:15:00Z"), endTime: at("2026-12-02T09:00:00Z"), tags: []});
		expect(c.entries(N1)[0]).toMatchObject({label: "renamed", startTime: at("2026-12-02T08:15:00Z"), duration: 45 * 60_000});
		c.save("r:ABC", {label: "by hand", startTime: at("2026-12-02T07:00:00Z"), endTime: at("2026-12-02T07:30:00Z"), tags: ["x"]});
		expect(c.entries("r:ABC")).toHaveLength(1);
		expect(() => c.save(N1, {label: "", startTime: at("2026-12-02T09:00:00Z"), endTime: at("2026-12-02T08:00:00Z"), tags: []})).toThrow(/before the start/);
		expect(() => c.save(N1, {label: "", startTime: at("2026-12-02T11:00:00Z"), endTime: null, tags: []})).toThrow(/future/);
		c.remove(N1, A);
		expect(c.entries(N1)).toHaveLength(0);
		expect(h.sources).toContain("remote");
	});
});
