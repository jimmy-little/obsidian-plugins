import {Notice} from "obsidian";
import type {DaybookReminder} from "../../daybook/reminders";
import type {RemindersBridge} from "../../conduit/remindersBridge";
import {reminderDueOnDay} from "./reminderDrop";

/** Move a dropped reminder to `dateIso` (keeping its time of day); returns whether anything changed. */
export async function rescheduleReminderToDay(
	bridge: RemindersBridge | null,
	reminders: DaybookReminder[],
	uuid: string,
	dateIso: string,
	onChanged: () => void | Promise<void>,
): Promise<boolean> {
	const r = reminders.find((x) => x.uuid === uuid);
	if (!r || r.ghost) return false;
	if (!bridge) {
		new Notice("Fulcrum Bridge isn't reachable, so the reminder can't be rescheduled from here.");
		return false;
	}
	if (r.due_date === dateIso) return false;
	try {
		await bridge.update(uuid, {due: reminderDueOnDay(r, dateIso)});
		await bridge.mirrorSync?.().catch(() => undefined);
		await onChanged();
		return true;
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		new Notice(msg.length < 120 ? msg : "Could not reschedule the reminder.");
		return false;
	}
}
