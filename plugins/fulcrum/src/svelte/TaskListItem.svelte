<script lang="ts">
	import type {WorkspaceLeaf} from "obsidian";
	import type {FulcrumHost} from "../fulcrum/pluginBridge";
	import type {IndexedProject, IndexedTask} from "../fulcrum/types";
	import type {RemindersBridge} from "../conduit/remindersBridge";
	import type {MixedListItem} from "../fulcrum/tasks/mixedTaskList";
	import {calendarTaskDragKey} from "../fulcrum/calendar/calendarTaskSchedule";
	import TaskCard from "./TaskCard.svelte";
	import ReminderCardNote from "./ReminderCardNote.svelte";

	/** One row of a project's merged task list: a task (with its drag grip) or an Apple Reminder. */
	export let item: MixedListItem;
	export let plugin: FulcrumHost;
	export let anchorLeaf: WorkspaceLeaf | undefined = undefined;
	export let draggedTaskKey: string | null = null;
	export let onTaskDragStart: (ev: DragEvent, task: IndexedTask) => void;
	export let onTaskDragEnd: () => void;
	export let reminderProject: IndexedProject | null = null;
	export let bridge: RemindersBridge | null = null;
	export let onRemindersChanged: () => void | Promise<void> = () => {};
</script>

{#if item.kind === "task"}
	<li
		class="fulcrum-task-drag-row fulcrum-task-list-panel__drag-row"
		class:fulcrum-task-drag-row--dragging={draggedTaskKey === calendarTaskDragKey(item.task)}
	>
		<span
			class="fulcrum-task-drag-row__grip fulcrum-calendar__unscheduled-grip"
			aria-hidden="true"
			draggable="true"
			role="button"
			tabindex="0"
			aria-label="Drag task"
			on:dragstart={(e) => onTaskDragStart(e, item.task)}
			on:dragend={onTaskDragEnd}
		>⋮⋮</span>
		<div class="fulcrum-task-drag-row__card fulcrum-task-list-panel__card-wrap">
			<TaskCard {plugin} task={item.task} done={false} {anchorLeaf} />
		</div>
	</li>
{:else}
	<li class="fulcrum-task-drag-row fulcrum-task-list-panel__drag-row fulcrum-task-list-panel__drag-row--reminder">
		<!-- Same width as a task's grip so the cards line up; reminders aren't draggable. -->
		<span class="fulcrum-task-drag-row__grip fulcrum-calendar__unscheduled-grip" style="visibility: hidden" aria-hidden="true">⋮⋮</span>
		<div class="fulcrum-task-drag-row__card fulcrum-task-list-panel__card-wrap">
			<ReminderCardNote
				{plugin}
				reminder={item.reminder}
				{bridge}
				project={reminderProject}
				depth={item.depth}
				subtaskCount={item.subtaskCount}
				onChanged={onRemindersChanged}
			/>
		</div>
	</li>
{/if}
