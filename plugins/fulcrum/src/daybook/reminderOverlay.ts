/**
 * Optimistic completion state for Apple Reminders. Ticking a reminder off writes to Reminders at once, but
 * Daybook only learns of it when the Mac bridge next pushes (seconds when idle, longer if a sync is already
 * running), so reads keep returning the old state and the card appears untouched. We remember the change
 * locally and apply it to every Daybook read until the server agrees, or a time limit passes. Pure: no
 * Obsidian imports.
 */
import type {DaybookReminder} from "./reminders";

/** Give up on a pending change after this long (a failed sync shouldn't hide reality forever). */
export const OVERLAY_TTL_MS = 2 * 60_000;

type Status = "open" | "completed" | "all";

const pending = new Map<string, {completed: boolean; at: number}>();

/** Remember that a reminder was just completed (or reopened) here. */
export function markReminderCompleted(uuid: string, completed: boolean, now: number = Date.now()): void {
	pending.set(uuid, {completed, at: now});
}

const pendingSubtasks: {parentUuid: string; title: string; at: number; uuid: string}[] = [];

/** Remember a subtask just added here, so it shows under its parent before Daybook has it. */
export function markSubtaskAdded(parentUuid: string, title: string, now: number = Date.now()): void {
	pendingSubtasks.push({parentUuid, title, at: now, uuid: `pending-subtask:${parentUuid}:${now}`});
}

export function clearReminderOverlay(): void {
	pending.clear();
	pendingSubtasks.length = 0;
}

/** Appends placeholder rows for subtasks the server doesn't list yet; forgets ones it now does (or that expired). */
function withPendingSubtasks(rows: DaybookReminder[], status: Status, now: number): DaybookReminder[] {
	for (let i = pendingSubtasks.length - 1; i >= 0; i--) {
		const p = pendingSubtasks[i]!;
		const seen = rows.some((r) => r.parent_uuid === p.parentUuid && r.title.trim() === p.title.trim());
		if (now - p.at > OVERLAY_TTL_MS || seen) pendingSubtasks.splice(i, 1);
	}
	if (pendingSubtasks.length === 0 || status === "completed") return rows;
	const out = [...rows];
	for (const p of pendingSubtasks) {
		const parent = rows.find((r) => r.uuid === p.parentUuid);
		if (!parent) continue;
		out.push({
			...parent,
			uuid: p.uuid,
			parent_uuid: p.parentUuid,
			title: p.title,
			notes: null,
			url: null,
			tags: [],
			priority: null,
			flagged: false,
			urgent: false,
			completed: false,
			completed_at: null,
			due_at: null,
			due_date: null,
			all_day: false,
			recurrence: null,
			position: null,
		});
	}
	return out;
}

/**
 * Rows as the user last left them: a pending completion hides the row from an `open` read (and a pending
 * reopen from a `completed` read), otherwise flips its flag. Changes the server already reflects, and
 * expired ones, are forgotten.
 */
export function applyReminderOverlay(
	rows: DaybookReminder[],
	status: Status = "open",
	now: number = Date.now(),
): DaybookReminder[] {
	return withPendingSubtasks(applyCompletionOverlay(rows, status, now), status, now);
}

function applyCompletionOverlay(rows: DaybookReminder[], status: Status, now: number): DaybookReminder[] {
	if (pending.size === 0) return rows;
	for (const [uuid, p] of pending) if (now - p.at > OVERLAY_TTL_MS) pending.delete(uuid);
	if (pending.size === 0) return rows;
	const out: DaybookReminder[] = [];
	for (const row of rows) {
		const p = pending.get(row.uuid);
		if (!p) {
			out.push(row);
			continue;
		}
		if (row.completed === p.completed) {
			pending.delete(row.uuid);
			out.push(row);
			continue;
		}
		if (status === "open" && p.completed) continue;
		if (status === "completed" && !p.completed) continue;
		out.push({...row, completed: p.completed});
	}
	return out;
}
