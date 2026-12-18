/**
 * Time tracking on an Apple Reminder. A reminder has no vault note, so its time is logged on the note of the
 * project its list is linked to, with the entry labelled by the reminder title (see timer/labelledTimer.ts).
 */
import {entryHasLabel, timerLabel, toggleLabelledTimer, type LabelledTimerHost} from "../timer/labelledTimer";
import type {TimeEntry} from "../timer/types";
import {reminderTimerKey} from "../timer/daybookTimeStore";

export type ReminderTimerHost = LabelledTimerHost;

/** The label a reminder's timer entry carries. */
export const reminderTimerLabel = timerLabel;

/** True when the project note's running entry belongs to this reminder (matched by label). */
export const entryIsForReminder = (entry: TimeEntry | null | undefined, title: string): boolean =>
	entryHasLabel(entry, title);

/** Play/stop for a reminder's card. Returns whether a timer is now running for the reminder. */
export function toggleReminderTimer(
	host: ReminderTimerHost,
	project: {name: string; filePath: string},
	reminderTitle: string,
): Promise<boolean> {
	return toggleLabelledTimer(host, {path: project.filePath, projectName: project.name, title: reminderTitle});
}

/**
 * The running timer for a reminder, wherever it was logged: on its project note labelled with the title
 * (started from Fulcrum's menu), or on the reminder's own `r:<UUID>` key (started from a card's play
 * button). `path` is what the timer widgets take to follow and stop it.
 */
export function runningReminderTimer(
	timer: {findActiveEntryForFile(path: string): TimeEntry | null},
	reminder: {uuid: string; title: string},
	projectPath: string | null,
): {entry: TimeEntry; path: string} | null {
	const own = reminderTimerKey(reminder.uuid);
	const byKey = timer.findActiveEntryForFile(own);
	if (byKey) return {entry: byKey, path: own};
	if (projectPath) {
		const onProject = timer.findActiveEntryForFile(projectPath);
		if (entryIsForReminder(onProject, reminder.title)) return {entry: onProject!, path: projectPath};
	}
	return null;
}

/**
 * True when an unfinished reminder has time against it, running or logged: work that has been given time
 * has started. Reminders has no such status, so this only drives Fulcrum's display. Time is found on the
 * reminder's own key, or on its project note under a label equal to the title.
 */
export function reminderHasTime(
	timer: {daybook?: {entriesFor(path: string): TimeEntry[]} | null},
	reminder: {uuid: string; title: string; completed: boolean},
	projectPath: string | null,
): boolean {
	if (reminder.completed) return false;
	const backend = timer.daybook;
	if (!backend) return false;
	if (backend.entriesFor(reminderTimerKey(reminder.uuid)).some((e) => e.startTime != null)) return true;
	const label = timerLabel(reminder.title);
	if (!projectPath || !label) return false;
	return backend.entriesFor(projectPath).some((e) => e.startTime != null && e.label.trim() === label);
}

/** Everything logged against a reminder (stopped entries plus the running one so far), in ms. */
export function reminderTrackedMs(
	timer: {
		daybook?: {entriesFor(path: string): TimeEntry[]} | null;
		getActiveEntryElapsedMs(entry: TimeEntry): number;
	},
	reminder: {uuid: string; title: string},
	projectPath: string | null,
): number {
	const backend = timer.daybook;
	if (!backend) return 0;
	const label = timerLabel(reminder.title);
	const seen = new Set<string>();
	let total = 0;
	const add = (e: TimeEntry): void => {
		if (e.startTime == null || seen.has(e.id)) return;
		seen.add(e.id);
		total += e.endTime == null ? timer.getActiveEntryElapsedMs(e) : Math.max(0, e.endTime - e.startTime);
	};
	for (const e of backend.entriesFor(reminderTimerKey(reminder.uuid))) add(e);
	if (projectPath && label) for (const e of backend.entriesFor(projectPath)) if (e.label.trim() === label) add(e);
	return total;
}
