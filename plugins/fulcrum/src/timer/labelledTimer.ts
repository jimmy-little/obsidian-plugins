/**
 * Timers for things that have no note of their own (Apple Reminders, inline tasks): the time is logged on an
 * existing note and the entry's label carries the item's title. The timer module runs one timer per note, so
 * "running for this item" means the note's running entry has this label. Pure: no Obsidian imports.
 */
import type {TimeEntry} from "./types";

export function timerLabel(title: string): string {
	return title.trim();
}

/** True when `entry` is running and labelled with `title`. */
export function entryHasLabel(entry: TimeEntry | null | undefined, title: string): boolean {
	if (!entry || entry.startTime == null || entry.endTime != null) return false;
	const label = timerLabel(title);
	return label.length > 0 && entry.label.trim() === label;
}

export interface LabelledTimerHost {
	timer: {findActiveEntryForFile(path: string): TimeEntry | null};
	startTimerInNote(
		notePath: string,
		options?: {projectName?: string | null; noteTitle?: string | null},
	): Promise<void>;
	stopTimerInNote(notePath: string): Promise<void>;
	bumpTimerRevision(): void;
}

export interface LabelledTimerTarget {
	/** The note the time is logged on. */
	path: string;
	/** Project to merge into that note's frontmatter, or null to leave it alone. */
	projectName: string | null;
	/** Entry label, i.e. the item's title. */
	title: string;
}

/**
 * Start a timer for the item. Anything else running on the note is stopped first; if the item's own timer is
 * already running nothing changes. Returns true once the item's timer is running.
 */
export async function startLabelledTimer(host: LabelledTimerHost, target: LabelledTimerTarget): Promise<boolean> {
	const running = host.timer.findActiveEntryForFile(target.path);
	if (running) {
		if (entryHasLabel(running, target.title)) return true;
		await host.stopTimerInNote(target.path);
	}
	await host.startTimerInNote(target.path, {
		projectName: target.projectName,
		noteTitle: timerLabel(target.title),
	});
	host.bumpTimerRevision();
	return true;
}

/** Play/stop: stops the item's own running timer, otherwise starts it. Returns whether it is now running. */
export async function toggleLabelledTimer(host: LabelledTimerHost, target: LabelledTimerTarget): Promise<boolean> {
	const running = host.timer.findActiveEntryForFile(target.path);
	if (running && entryHasLabel(running, target.title)) {
		await host.stopTimerInNote(target.path);
		host.bumpTimerRevision();
		return false;
	}
	return startLabelledTimer(host, target);
}
