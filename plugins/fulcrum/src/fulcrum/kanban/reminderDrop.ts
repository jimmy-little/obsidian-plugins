import type {App} from "obsidian";
import {markReminderCompleted} from "../../daybook/reminderOverlay";
import type {RemindersBridge} from "../../conduit/remindersBridge";
import {readProjectListId} from "../../conduit/mapping";
import type {DaybookReminderList} from "../../daybook/reminders";
import type {FulcrumSettings, KanbanDimension} from "../settingsDefaults";
import {normalizeStatusKey, parseDoneStatusSet, parseTaskStatusChoices} from "../settingsDefaults";
import type {IndexedProject} from "../types";
import {representativeDateForBucket, type DateBucketId} from "./dateBuckets";
import {NO_PROJECT, reminderStatusColumnId} from "./buildBoard";
import type {KanbanReminderCard} from "./types";

/**
 * What dropping a reminder on a board column means, as a plan (pure, so it's testable) that
 * applyReminderDropPlan then carries out through Fulcrum Bridge. Status columns stand for the sections
 * of the reminder's list (a Done column completes it); project columns move it to that project's list;
 * date columns set its due date; area columns are refused (the area comes from the project).
 */
export type ReminderDropPlan =
	| {kind: "none"}
	| {kind: "complete"}
	| {kind: "section"; target: {sectionId: string} | {newSection: string} | null}
	| {kind: "move-list"; listId: string}
	| {kind: "due"; due: string | null}
	| {kind: "refuse"; message: string};

export function planReminderDrop(params: {
	card: KanbanReminderCard;
	dimension: KanbanDimension;
	toColumnId: string;
	/** The target column's label, for naming a new section. */
	toColumnLabel: string;
	settings: FulcrumSettings;
	/** The reminder's list (for its sections). */
	list: DaybookReminderList | null;
	/** Target project for a project column, if any. */
	toProject: IndexedProject | null;
	/** Its linked Reminders list uuid. */
	toProjectListId: string | null;
}): ReminderDropPlan {
	const {card, dimension, toColumnId, settings} = params;
	switch (dimension) {
		case "status": {
			const done = parseDoneStatusSet(settings.taskDoneStatuses);
			if (done.has(normalizeStatusKey(toColumnId))) return {kind: "complete"};
			const statuses = parseTaskStatusChoices(settings);
			const current = reminderStatusColumnId(card.reminder.section, statuses, done);
			if (current === toColumnId) return {kind: "none"};
			const key = normalizeStatusKey(toColumnId);
			const section = params.list?.sections.find((s) => normalizeStatusKey(s.title) === key);
			if (section) return {kind: "section", target: {sectionId: section.uuid}};
			// The first (default) column means "no section", unless a section is named like it (above).
			const first = reminderStatusColumnId(null, statuses, done);
			if (key === first) return {kind: "section", target: null};
			return {kind: "section", target: {newSection: params.toColumnLabel}};
		}
		case "project": {
			if (toColumnId === NO_PROJECT || !params.toProject) {
				return {kind: "refuse", message: "A reminder lives in a Reminders list, so it needs a project that's linked to one."};
			}
			if (!params.toProjectListId) {
				return {kind: "refuse", message: `${params.toProject.name} isn't linked to a Reminders list. Use "Set Reminders list…" on the project first.`};
			}
			if (params.toProjectListId === card.reminder.list_uuid) return {kind: "none"};
			return {kind: "move-list", listId: params.toProjectListId};
		}
		case "date": {
			if (toColumnId === "unscheduled") return {kind: "due", due: null};
			const iso = representativeDateForBucket(toColumnId as DateBucketId, settings.calendarFirstDayOfWeek);
			return iso ? {kind: "due", due: iso} : {kind: "none"};
		}
		case "area":
			return {kind: "refuse", message: "A reminder's area comes from its project. Move it to a project in that area instead."};
		default:
			return {kind: "none"};
	}
}

export async function applyReminderDropPlan(
	bridge: RemindersBridge,
	uuid: string,
	plan: ReminderDropPlan,
): Promise<boolean> {
	switch (plan.kind) {
		case "complete":
			await bridge.complete(uuid);
			markReminderCompleted(uuid, true);
			break;
		case "section":
			if (!bridge.setSection) throw new Error("This Fulcrum Bridge can't move reminders between sections. Update it.");
			await bridge.setSection(uuid, plan.target);
			return true; // the bridge already synced the mirror
		case "move-list":
			await bridge.editReminder(uuid, {listId: plan.listId});
			break;
		case "due":
			await bridge.editReminder(uuid, {due: plan.due});
			break;
		default:
			return false;
	}
	await bridge.mirrorSync?.().catch(() => undefined);
	return true;
}

export function projectListIdFor(app: App, settings: FulcrumSettings, project: IndexedProject | null): string | null {
	return project ? readProjectListId(app, project, settings) : null;
}
