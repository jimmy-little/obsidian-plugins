import type {FulcrumHost} from "../fulcrum/pluginBridge";
import type {IndexedProject} from "../fulcrum/types";
import {kanbanReminderCardId, type KanbanReminderCard} from "../fulcrum/kanban/types";
import {daybookConnection} from "./connection";
import {projectsByReminderList} from "./reminderCard";
import {DaybookRemindersClient, type DaybookReminder, type DaybookReminderList} from "./reminders";

export interface KanbanReminders {
	cards: KanbanReminderCard[];
	/** Lists by uuid, with their sections (status columns map to these). */
	lists: Map<string, DaybookReminderList>;
}

/**
 * Open reminders of the lists linked to these projects, as board cards: top-level reminders only, with
 * their open subtasks as a count. Null when Daybook isn't set up or no project has a list.
 */
export async function loadKanbanReminders(
	host: FulcrumHost,
	projects: readonly IndexedProject[],
): Promise<KanbanReminders | null> {
	const client = DaybookRemindersClient.fromConnection(daybookConnection(host.app, host.settings));
	if (!client) return null;
	const byList = projectsByReminderList(host.app, host.settings, projects);
	if (byList.size === 0) return null;
	const [rows, lists] = await Promise.all([client.reminders({list: [...byList.keys()]}), client.lists()]);
	return {
		cards: toKanbanReminderCards(rows, byList),
		lists: new Map(lists.map((l) => [l.uuid, l])),
	};
}

export function toKanbanReminderCards(
	rows: readonly DaybookReminder[],
	projectByList: ReadonlyMap<string, IndexedProject>,
): KanbanReminderCard[] {
	const subtasks = new Map<string, number>();
	for (const r of rows) {
		if (r.parent_uuid && !r.completed) subtasks.set(r.parent_uuid, (subtasks.get(r.parent_uuid) ?? 0) + 1);
	}
	return rows
		.filter((r) => !r.parent_uuid && !r.completed)
		.map((r) => ({
			kind: "reminder" as const,
			id: kanbanReminderCardId(r.uuid),
			reminder: r,
			project: projectByList.get(r.list_uuid) ?? null,
			subtaskCount: subtasks.get(r.uuid) ?? 0,
		}));
}
