/**
 * Time tracking on an Apple Reminder. A reminder has no vault note, so its time is logged on the note of the
 * project its list is linked to, with the entry labelled by the reminder title (see timer/labelledTimer.ts).
 */
import {entryHasLabel, timerLabel, toggleLabelledTimer, type LabelledTimerHost} from "../timer/labelledTimer";
import type {TimeEntry} from "../timer/types";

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
