import {Notice} from "obsidian";
import type {FulcrumHost} from "../pluginBridge";
import type {IndexedProject} from "../types";
import {readProjectListId} from "../../conduit/mapping";
import {
	FULCRUM_CALENDAR_TASK_MIME,
	findTaskByDragKey,
	waitForNextFileResolved,
} from "../calendar/calendarTaskSchedule";
import {applyTaskProjectChange} from "../kanban/taskFieldUpdate";
import {FULCRUM_REMINDER_MIME} from "./reminderDrop";
import {tasksViewRemindersRefresh} from "./tasksViewStore";

/** True when the drag carries a task or reminder that can be assigned to a project. */
export function isProjectAssignDrag(dt: DataTransfer | null): boolean {
	return !!dt && (dt.types.includes(FULCRUM_CALENDAR_TASK_MIME) || dt.types.includes(FULCRUM_REMINDER_MIME));
}

/**
 * A task or reminder dropped on a project: task notes and inline tasks get the project link; reminders move
 * to the Reminders list linked to that project. Returns whether the drop was one we handle.
 */
export async function handleProjectAssignDrop(
	host: FulcrumHost,
	dt: DataTransfer,
	project: IndexedProject,
): Promise<boolean> {
	const reminderUuid = dt.getData(FULCRUM_REMINDER_MIME);
	if (reminderUuid) {
		const listId = readProjectListId(host.app, project, host.settings);
		if (!listId) {
			new Notice(`${project.name} isn't linked to a Reminders list, so a reminder can't be moved there.`);
			return true;
		}
		try {
			const bridge = await host.getRemindersBridge();
			await bridge.editReminder(reminderUuid, {listId});
			await bridge.mirrorSync?.().catch(() => undefined);
			tasksViewRemindersRefresh.update((n) => n + 1);
			new Notice(`Moved to ${project.name}.`);
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			new Notice(msg.length < 120 ? msg : "Could not move the reminder.");
		}
		return true;
	}

	const raw = dt.getData(FULCRUM_CALENDAR_TASK_MIME);
	if (!raw) return false;
	const snapshot = host.vaultIndex.getSnapshot();
	const task = findTaskByDragKey(snapshot.tasks, raw);
	if (!task) return true;
	const resolved = waitForNextFileResolved(host.app, task.file);
	try {
		await applyTaskProjectChange(host.app, task, host.settings, project.file.path, snapshot.projects);
		new Notice(`Moved to ${project.name}.`);
	} catch (e) {
		console.error(e);
		new Notice("Could not change the task's project.");
	} finally {
		await resolved;
		host.vaultIndex.scheduleRebuild();
	}
	return true;
}
