/**
 * Start, stop and adjust Daybook timers on any target: a note (its vault path) or an Apple Reminder
 * (`r:<UUID>`). Used by the timer panel and the play buttons on reminder cards. One timer runs at a time;
 * the rule itself lives in {@link DaybookTimerBackend.saveEntry}, so every start path follows it.
 * No Obsidian imports, so it runs under vitest.
 */
import {newTimerEntryId} from "./daybookTimeStore";
import type {DaybookTimerBackend} from "./daybookTimerBackend";
import type {TimeEntry} from "./types";

export interface TimerTarget {
	/** Note vault path, or `r:<UUID>` for a reminder (see reminderTimerKey). */
	key: string;
	/** What the time was spent on: the note title or reminder title. */
	label: string;
	/** Vault path of the project note it counts toward, when the caller knows it (reminders). */
	projectPath?: string | null;
}

export interface RunningTimer {
	key: string;
	entry: TimeEntry;
}

export interface RecentTarget {
	key: string;
	label: string;
	lastStart: number;
}

export class TimerControl {
	constructor(
		private readonly backend: DaybookTimerBackend,
		/** Told the project of a target started here, so later writes (stop, adjust) can send it too. */
		private readonly rememberProject: (key: string, projectPath: string | null) => void = () => undefined,
		private readonly now: () => number = Date.now,
	) {}

	/** The running timer (the latest, should a second device's start not have been folded in yet). */
	current(): RunningTimer | null {
		return this.backend.running().at(-1) ?? null;
	}

	isRunning(key: string): boolean {
		return this.backend.running().some((r) => r.key === key);
	}

	/** Start a timer on `target`, ending whatever runs. A no-op when `target` already runs. */
	start(target: TimerTarget): void {
		if (this.isRunning(target.key)) return;
		if (target.projectPath !== undefined) this.rememberProject(target.key, target.projectPath);
		const entry: TimeEntry = {
			id: newTimerEntryId(),
			label: target.label,
			startTime: this.now(),
			endTime: null,
			duration: 0,
			isPaused: false,
			tags: [],
		};
		this.backend.saveEntry(target.key, entry, target.projectPath);
		this.backend.announce([target.key]);
	}

	/** Stop the timer on `key`, or every running timer when no key is given. */
	stop(key?: string): void {
		const end = this.now();
		for (const r of this.backend.running()) {
			if (key && r.key !== key) continue;
			const start = r.entry.startTime ?? end;
			this.backend.saveEntry(r.key, {...r.entry, endTime: Math.max(end, start), duration: Math.max(0, end - start), tags: [...r.entry.tags]});
			this.backend.announce([r.key]);
		}
	}

	/** Start `target`, or stop it when it's the one running. */
	toggle(target: TimerTarget): void {
		if (this.isRunning(target.key)) this.stop(target.key);
		else this.start(target);
	}

	/**
	 * Move the running timer's start (e.g. "I actually began 10 minutes ago"). Never into the future, and
	 * never before the end of the previous entry on the same target, so entries don't overlap.
	 */
	setStart(key: string, entryId: string, startMs: number): void {
		const entry = this.backend.entriesFor(key).find((e) => e.id === entryId);
		if (!entry || entry.endTime != null) return;
		const earlier = this.backend
			.entriesFor(key)
			.filter((e) => e.id !== entryId && e.endTime != null && (e.startTime ?? 0) < (entry.startTime ?? 0))
			.map((e) => e.endTime!);
		const floor = earlier.length ? Math.max(...earlier) : -Infinity;
		const start = Math.min(this.now(), Math.max(floor, startMs));
		if (start === entry.startTime) return;
		this.backend.saveEntry(key, {...entry, startTime: start, tags: [...entry.tags]});
		this.backend.announce([key]);
	}

	/** Entries on a target, newest first. */
	entries(key: string): TimeEntry[] {
		return [...this.backend.entriesFor(key)].reverse();
	}

	/**
	 * Save an edited entry, or a new one (fresh id) added by hand. An end before the start is rejected; no
	 * end means it's running, which ends any other running timer.
	 */
	save(key: string, entry: Omit<TimeEntry, "duration" | "isPaused" | "id"> & {id?: string}): void {
		if (entry.startTime == null) throw new Error("An entry needs a start time.");
		if (entry.endTime != null && entry.endTime < entry.startTime) throw new Error("The end is before the start.");
		if (entry.startTime > this.now()) throw new Error("The start is in the future.");
		const full: TimeEntry = {
			id: entry.id || newTimerEntryId(),
			label: entry.label,
			startTime: entry.startTime,
			endTime: entry.endTime,
			duration: entry.endTime != null ? entry.endTime - entry.startTime : 0,
			isPaused: false,
			tags: [...(entry.tags ?? [])],
		};
		this.backend.saveEntry(key, full);
		this.backend.announce([key]);
	}

	remove(key: string, entryId: string): void {
		this.backend.deleteEntry(key, entryId);
		this.backend.announce([key]);
	}

	/** Targets timed most recently (not the running one), newest first: one-click restarts. */
	recent(limit = 6): RecentTarget[] {
		const running = new Set(this.backend.running().map((r) => r.key));
		const out: RecentTarget[] = [];
		for (const key of this.backend.paths()) {
			if (running.has(key)) continue;
			const entries = this.backend.entriesFor(key).filter((e) => e.startTime != null);
			const last = entries.at(-1);
			if (last) out.push({key, label: last.label, lastStart: last.startTime!});
		}
		return out.sort((a, b) => b.lastStart - a.lastStart).slice(0, limit);
	}
}
