import type {IndexedArea, IndexedProject, IndexedTask} from "../types";
import type {DaybookReminder} from "../../daybook/reminders";

export type KanbanCardKind = "project" | "task" | "reminder";

export type KanbanProjectCard = {
	kind: "project";
	id: string;
	project: IndexedProject;
};

export type KanbanTaskCard = {
	kind: "task";
	id: string;
	task: IndexedTask;
	done: boolean;
};

/** An open Apple Reminder (from Daybook's mirror) on a task board. Columns map to its list's sections. */
export type KanbanReminderCard = {
	kind: "reminder";
	id: string;
	reminder: DaybookReminder;
	/** The project whose linked list holds it. */
	project: IndexedProject | null;
	/** Open subtasks (shown as a count; subtasks aren't cards of their own). */
	subtaskCount: number;
	/** A timer is running on it: shown as in progress in Fulcrum (Reminders has no such status). */
	running?: boolean;
};

export type KanbanCard = KanbanProjectCard | KanbanTaskCard | KanbanReminderCard;

export type KanbanColumnDef = {
	id: string;
	label: string;
	area?: IndexedArea;
	project?: IndexedProject;
};

export type KanbanLaneDef = {
	id: string;
	label: string;
	area?: IndexedArea;
	project?: IndexedProject;
};

export type KanbanCell = {
	laneId: string;
	columnId: string;
	cards: KanbanCard[];
};

export type KanbanBoard = {
	columns: KanbanColumnDef[];
	lanes: KanbanLaneDef[];
	cells: Map<string, KanbanCard[]>;
};

export function kanbanCellKey(laneId: string, columnId: string): string {
	return `${laneId}\u0000${columnId}`;
}

export function kanbanProjectCardId(project: IndexedProject): string {
	return `p:${project.file.path}`;
}

export function kanbanReminderCardId(uuid: string): string {
	return `r:${uuid}`;
}

export function kanbanTaskCardId(task: IndexedTask): string {
	if (task.source === "inline" && task.line != null) {
		return `t:${task.file.path}:${task.line}`;
	}
	return `t:${task.file.path}`;
}
