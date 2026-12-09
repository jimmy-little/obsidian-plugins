<script lang="ts">
	import {Notice, setIcon} from "obsidian";
	import type {FulcrumHost} from "../fulcrum/pluginBridge";
	import type {TasksViewColumnId} from "../fulcrum/settingsDefaults";
	import type {DaybookReminder} from "../daybook/reminders";
	import {markReminderCompleted} from "../daybook/reminderOverlay";
	import type {RemindersBridge} from "../conduit/remindersBridge";
	import {reminderDueText} from "../daybook/reminderCard";
	import {taskStatusRingCss} from "../fulcrum/utils/taskAgendaDisplay";
	import {gridTemplateForColumns} from "../fulcrum/tasks/tasksViewModel";
	import {FULCRUM_REMINDER_MIME} from "../fulcrum/tasks/reminderDrop";
	import {setCalendarTaskDragActive, timerRevision} from "../fulcrum/stores";
	import type {IndexedProject} from "../fulcrum/types";
	import {showFulcrumReminderContextMenu} from "../fulcrum/reminderContextMenu";
	import {entryIsForReminder} from "../daybook/reminderTimer";

	export let plugin: FulcrumHost;
	export let reminder: DaybookReminder;
	export let columns: TasksViewColumnId[];
	/** List name -> project name, for the project column. */
	export let projectNameForList: (listUuid: string, listName: string) => string = (_u, n) => n;
	export let bridge: RemindersBridge | null = null;
	/** The project the reminder's list is linked to; its note carries the tracked time. Null: no timer. */
	export let project: IndexedProject | null = null;
	export let onChanged: () => void | Promise<void> = () => {};

	let busy = false;

	function bindIcon(node: HTMLElement, name: string) {
		setIcon(node, name);
		return {
			update(next: string) {
				node.empty();
				setIcon(node, next);
			},
			destroy() {
				node.empty();
			},
		};
	}

	function openInReminders(ev: MouseEvent): void {
		ev.stopPropagation();
		window.open(reminder.reminders_url);
	}

	async function toggleDone(ev: Event): Promise<void> {
		ev.stopPropagation();
		if (!bridge || busy) return;
		busy = true;
		try {
			if (reminder.completed) await bridge.reopen(reminder.uuid);
			else await bridge.complete(reminder.uuid);
			markReminderCompleted(reminder.uuid, !reminder.completed);
			await bridge.mirrorSync?.().catch(() => undefined);
			await onChanged();
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			new Notice(msg.length < 120 ? msg : "Could not update the reminder.");
		} finally {
			busy = false;
		}
	}

	function onContextMenu(ev: MouseEvent): void {
		showFulcrumReminderContextMenu(ev, {host: plugin, reminder, bridge, project, onChanged});
	}

	function onDragStart(ev: DragEvent): void {
		ev.dataTransfer?.setData(FULCRUM_REMINDER_MIME, reminder.uuid);
		ev.dataTransfer!.effectAllowed = "move";
		setCalendarTaskDragActive(true);
	}

	function onDragEnd(): void {
		setCalendarTaskDragActive(false);
	}

	$: rowGridStyle = `grid-template-columns: ${gridTemplateForColumns(columns)}`;
	$: void $timerRevision;
	$: activeEntry = project ? plugin.timer.findActiveEntryForFile(project.file.path) : null;
	$: timerActive = entryIsForReminder(activeEntry, reminder.title);
	$: due = reminderDueText(reminder);
	$: ring = taskStatusRingCss({dueDate: reminder.due_date ?? undefined, priority: reminder.priority ?? undefined}, false);
</script>

<div
	class="fulcrum-tasks-row fulcrum-tasks-row--reminder"
	style={rowGridStyle}
	role="button"
	tabindex="0"
	draggable="true"
	on:dragstart={onDragStart}
	on:dragend={onDragEnd}
	on:dblclick={openInReminders}
	on:contextmenu={onContextMenu}
	on:keydown={(e) => {
		if (e.key === "Enter") window.open(reminder.reminders_url);
	}}
>
	<span
		class="fulcrum-tasks-row__status"
		role="button"
		tabindex="0"
		title={bridge ? "Complete in Reminders" : "Fulcrum Bridge isn't reachable"}
		style={`color: ${ring}`}
		on:click={toggleDone}
		on:keydown={(e) => {
			if (e.key === "Enter") void toggleDone(e);
		}}
	>
		<span class="fulcrum-tasks-row__in-progress-icon" use:bindIcon={"circle"} aria-hidden="true"></span>
	</span>
	{#each columns as col (col)}
		{#if col === "title"}
			<span class="fulcrum-tasks-row__title" title={reminder.title}>
				<span class="fulcrum-tasks-row__kind fulcrum-tasks-row__kind--reminder" title="Reminder" use:bindIcon={"list-todo"} aria-hidden="true"></span>
				{reminder.title}
				{#if reminder.recurrence}<span class="fulcrum-tasks-row__recur" title="Recurring">↻</span>{/if}
			</span>
		{:else if col === "project"}
			<span class="fulcrum-tasks-row__project fulcrum-muted">{projectNameForList(reminder.list_uuid, reminder.list)}</span>
		{:else if col === "due"}
			<span
				class="fulcrum-tasks-row__date"
				class:fulcrum-tasks-row__date--overdue={due.kind === "overdue"}
				class:fulcrum-tasks-row__date--today={due.kind === "today"}
			>{due.text}</span>
		{:else if col === "tags"}
			<span class="fulcrum-tasks-row__tags">{reminder.tags.map((t) => `#${t}`).join(", ")}</span>
		{:else if col === "priority"}
			<span class="fulcrum-tasks-row__meta">{reminder.priority ?? ""}</span>
		{:else}
			<span></span>
		{/if}
	{/each}
</div>
