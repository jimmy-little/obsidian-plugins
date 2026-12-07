/**
 * The timer module's in-memory view of time entries when they live on the Daybook server: note path →
 * entries. It loads everything once (a few hundred rows a year), keeps it fresh by comparing the set of
 * running timers every poll and reloading when it differs, and applies this device's edits at once while
 * the {@link DaybookTimeStore} queue sends them. No Obsidian imports, so it runs under vitest.
 */
import {normalizeTimerEntries} from "../fulcrum/utils/timerEntries";
import {isEntryUuid, newTimerEntryId, type DaybookTimeStore} from "./daybookTimeStore";
import type {TimeEntry} from "./types";

/** Don't hit an unreachable server more often than this while the first load keeps failing. */
const RETRY_FIRST_LOAD_MS = 15_000;

export const sameEntry = (a: TimeEntry, b: TimeEntry) =>
	a.id === b.id &&
	a.startTime === b.startTime &&
	a.endTime === b.endTime &&
	a.label === b.label &&
	a.tags.join("\u0000") === b.tags.join("\u0000");

const sameList = (a: TimeEntry[] | undefined, b: TimeEntry[] | undefined) => {
	if (!a || !b) return (a?.length ?? 0) === (b?.length ?? 0);
	return a.length === b.length && a.every((e, i) => sameEntry(e, b[i]!));
};

export class DaybookTimerBackend {
	private byPath = new Map<string, TimeEntry[]>();
	/** Project note per key, as stored on its latest entry that has one (Daybook keeps it per entry). */
	private projectByKey = new Map<string, string>();
	private loadedOnce = false;
	private inflight: Promise<void> | null = null;
	private lastAttempt = 0;

	constructor(
		readonly store: DaybookTimeStore,
		/**
		 * Called with the note paths whose entries changed: "remote" after a load or poll (the caller should
		 * adopt the new entries), "local" after this device's own edit (it already holds them).
		 */
		private readonly onChange: (paths: string[], source: "remote" | "local") => void,
		private readonly now: () => number = Date.now,
		/** The project note a note's time counts toward (sent with every write), or null. */
		private readonly projectFor: (path: string) => string | null = () => null,
	) {}

	/** Entries on one note, oldest first (empty when none or not loaded yet). */
	entriesFor(path: string): TimeEntry[] {
		return this.byPath.get(path) ?? [];
	}

	/** The project Daybook has for a key's time (latest entry that names one), or null. */
	storedProject(key: string): string | null {
		return this.projectByKey.get(key) ?? null;
	}

	/** Note paths that have at least one entry. */
	paths(): string[] {
		return [...this.byPath.keys()];
	}

	/** Resolves after the first successful load (or immediately if one already happened). */
	ensureLoaded(): Promise<void> {
		if (this.loadedOnce) return Promise.resolve();
		if (this.inflight) return this.inflight;
		if (this.now() - this.lastAttempt < RETRY_FIRST_LOAD_MS && this.lastAttempt) return Promise.resolve();
		return this.refreshAll();
	}

	/** Reload every entry from the server. A failed load keeps what's already here. */
	refreshAll(): Promise<void> {
		if (this.inflight) return this.inflight;
		this.lastAttempt = this.now();
		this.inflight = (async () => {
			const all = await this.store.listAll();
			if (!all) return;
			const grouped = new Map<string, TimeEntry[]>();
			const projects = new Map<string, {path: string; at: number}>();
			for (const {notePath, entry, projectPath} of all) {
				const list = grouped.get(notePath);
				if (list) list.push(entry);
				else grouped.set(notePath, [entry]);
				const at = entry.startTime ?? 0;
				if (projectPath && at >= (projects.get(notePath)?.at ?? -Infinity)) projects.set(notePath, {path: projectPath, at});
			}
			this.projectByKey = new Map([...projects].map(([k, v]) => [k, v.path]));
			const next = new Map<string, TimeEntry[]>();
			for (const [path, list] of grouped) {
				list.sort((a, b) => (a.startTime ?? 0) - (b.startTime ?? 0));
				next.set(path, normalizeTimerEntries(list));
			}
			const changed: string[] = [];
			for (const path of new Set([...this.byPath.keys(), ...next.keys()])) {
				if (!this.loadedOnce || !sameList(this.byPath.get(path), next.get(path))) changed.push(path);
			}
			this.byPath = next;
			this.loadedOnce = true;
			if (changed.length) this.onChange(changed, "remote");
		})().finally(() => {
			this.inflight = null;
		});
		return this.inflight;
	}

	/**
	 * Cheap poll: fetch only the running timers and reload everything when the set differs from what we
	 * show (one started or stopped on another device). Skipped while the server is unreachable.
	 */
	async refreshRunning(): Promise<void> {
		if (!this.loadedOnce) return this.ensureLoaded();
		const state = this.store.status.state;
		if (state === "offline" || state === "auth" || state === "unconfigured") {
			// A poll is also how we notice the server came back.
			return this.refreshAll();
		}
		const remote = await this.store.listRunning();
		const remoteIds = new Set(remote.map((r) => r.entry.id));
		const localIds = new Set<string>();
		for (const list of this.byPath.values()) for (const e of list) if (e.startTime != null && e.endTime == null) localIds.add(e.id);
		const same = remoteIds.size === localIds.size && [...remoteIds].every((id) => localIds.has(id));
		if (!same) await this.refreshAll();
	}

	/**
	 * Make the server's entries for a note match `local` (this device's working copy). Every start, stop,
	 * edit and delete in the timer UI changes that copy, so this one diff covers them all: changed or new
	 * entries are written, ones missing from `local` are deleted. Entries with no start time can't be
	 * sent and are left out. A legacy-style id (path-index-time) is replaced by a UUID in place.
	 * Callers must only pass a note they hold real state for, never a guess, since absence means delete.
	 */
	syncNote(path: string, local: TimeEntry[]): void {
		const sendable = local.filter((e) => e.startTime != null);
		const known = new Map(this.entriesFor(path).map((e) => [e.id, e]));
		for (const e of sendable) {
			if (!isEntryUuid(e.id)) e.id = newTimerEntryId();
			const before = known.get(e.id);
			if (!before || !sameEntry(before, e)) this.saveEntry(path, {...e, tags: [...e.tags]});
		}
		const keep = new Set(sendable.map((e) => e.id));
		for (const r of this.entriesFor(path)) if (!keep.has(r.id)) this.deleteEntry(path, r.id);
	}

	/** Timers running now (a start and no end), with the note path or reminder key they're on. */
	running(): Array<{key: string; entry: TimeEntry}> {
		const out: Array<{key: string; entry: TimeEntry}> = [];
		for (const [key, list] of this.byPath) {
			for (const entry of list) if (entry.startTime != null && entry.endTime == null) out.push({key, entry});
		}
		return out.sort((a, b) => (a.entry.startTime ?? 0) - (b.entry.startTime ?? 0));
	}

	/**
	 * This device started, stopped or edited an entry: show it now and queue the write.
	 *
	 * One timer at a time, the same rule the server applies: starting one ends every timer that started
	 * earlier, at the new start; if one that started later is already running, the new one ends where it
	 * began. Doing it here too means the change shows at once and holds offline. Keys whose timers were
	 * ended this way are reported as "remote" changes, since the caller doesn't hold their new state.
	 */
	saveEntry(path: string, entry: TimeEntry, projectPath?: string | null): void {
		const before = this.entriesFor(path).find((e) => e.id === entry.id);
		const wasRunning = !!before && before.startTime != null && before.endTime == null;
		const starts = entry.startTime != null && entry.endTime == null && !wasRunning;
		const ended: string[] = [];
		if (starts) {
			const start = entry.startTime!;
			for (const other of this.running()) {
				if (other.entry.id === entry.id) continue;
				const otherStart = other.entry.startTime ?? 0;
				if (otherStart <= start) {
					this.write(other.key, {...other.entry, endTime: start, duration: start - otherStart, tags: [...other.entry.tags]});
					ended.push(other.key);
				} else if (entry.endTime == null) {
					entry = {...entry, endTime: otherStart, duration: otherStart - start};
				}
			}
		}
		this.write(path, entry, projectPath);
		this.onChange([path], "local");
		// Even the same note: the caller's copy still shows its other timer running.
		if (ended.length) this.onChange([...new Set(ended)], "remote");
	}

	private write(path: string, entry: TimeEntry, projectPath?: string | null): void {
		const project = projectPath ?? this.projectFor(path);
		if (project) this.projectByKey.set(path, project);
		this.store.put(entry, path, project);
		const list = [...this.entriesFor(path)];
		const i = list.findIndex((e) => e.id === entry.id);
		if (i >= 0) list[i] = entry;
		else list.push(entry);
		list.sort((a, b) => (a.startTime ?? 0) - (b.startTime ?? 0));
		this.byPath.set(path, list);
	}

	/**
	 * Tell the listener these keys changed as if from another device: used when the change came from
	 * outside the note's own timer widget (the timer panel), so the widget adopts it instead of assuming
	 * it already holds it.
	 */
	announce(paths: string[]): void {
		if (paths.length) this.onChange(paths, "remote");
	}

	/** This device deleted an entry. */
	deleteEntry(path: string, id: string): void {
		this.store.remove(id);
		const list = this.entriesFor(path).filter((e) => e.id !== id);
		if (list.length) this.byPath.set(path, list);
		else this.byPath.delete(path);
		this.onChange([path], "local");
	}
}
