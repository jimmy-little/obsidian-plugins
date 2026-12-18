<script lang="ts">
	import type {FulcrumHost} from "../fulcrum/pluginBridge";
	import {indexRevision, settingsRevision, areaFilterState, viewProjectFilterPaths} from "../fulcrum/stores";
	import {isDoneStatus, parseDoneStatusSet} from "../fulcrum/settingsDefaults";
	import {buildAreaLifeModeMap} from "../fulcrum/utils/areaFocusFilter";
	import {
		buildWeekStripBlocks,
		weekStripDropDateIso,
		PAST_DUE_KEY,
		FUTURE_STRIP_KEY,
		UNSCHEDULED_STRIP_KEY,
	} from "../fulcrum/tasks/tasksViewModel";
	import {collectHorizonTasks} from "../fulcrum/tasks/horizonTasks";
	import {tasksViewFocusedIso, tasksViewSearch} from "../fulcrum/tasks/tasksViewStore";
	import {handleTasksViewDateDrop, tasksViewDragOver} from "../fulcrum/tasks/tasksViewDnD";
	import {matchesTasksSearch} from "../fulcrum/tasks/tasksSearch";
	import {FULCRUM_REMINDER_MIME} from "../fulcrum/tasks/reminderDrop";
	import {rescheduleReminderToDay} from "../fulcrum/tasks/rescheduleReminder";
	import type {DaybookReminder} from "../daybook/reminders";
	import type {RemindersBridge} from "../conduit/remindersBridge";

	export let plugin: FulcrumHost;
	export let reminders: DaybookReminder[] = [];
	export let reminderBridge: RemindersBridge | null = null;
	export let onRemindersChanged: () => void | Promise<void> = () => {};

	let snapshot = plugin.vaultIndex.getSnapshot();
	let dropTargetKey: string | null = null;

	$: rev = $indexRevision;
	$: {
		void rev;
		snapshot = plugin.vaultIndex.getSnapshot();
	}
	$: sRev = $settingsRevision;
	$: doneTask = (void sRev, parseDoneStatusSet(plugin.settings.taskDoneStatuses));
	$: areaFilter = $areaFilterState;
	$: lifeModeMap = buildAreaLifeModeMap(snapshot.areas, {
		projects: snapshot.projects,
		app: plugin.app,
		typeField: plugin.settings.typeField,
		areaTypeValue: plugin.settings.areaTypeValue,
		settings: plugin.settings,
	});
	$: selectedProjectPaths = $viewProjectFilterPaths;
	$: filteredTasks = collectHorizonTasks(
		snapshot,
		plugin.settings,
		areaFilter,
		lifeModeMap,
		doneTask,
		selectedProjectPaths,
	);
	$: search = $tasksViewSearch;
	$: blocks = buildWeekStripBlocks(
		filteredTasks.filter((t) => matchesTasksSearch(t.title, search)),
		undefined,
		reminders.filter((r) => matchesTasksSearch(r.title, search)),
	);
	$: focusedIso = $tasksViewFocusedIso;

	function onBlockClick(block: (typeof blocks)[0]): void {
		if (block.dateIso) tasksViewFocusedIso.set(block.dateIso);
		else if (block.isUnscheduled) tasksViewFocusedIso.set(UNSCHEDULED_STRIP_KEY);
		else if (block.isPast) tasksViewFocusedIso.set(PAST_DUE_KEY);
		else if (block.isFuture) tasksViewFocusedIso.set(FUTURE_STRIP_KEY);
	}

	function onDragOver(ev: DragEvent, key: string): void {
		tasksViewDragOver(ev);
		if (ev.dataTransfer?.types.includes(FULCRUM_REMINDER_MIME)) {
			ev.preventDefault();
			ev.dataTransfer.dropEffect = "move";
		}
		if (ev.defaultPrevented) dropTargetKey = key;
	}

	function onDragLeave(key: string): void {
		if (dropTargetKey === key) dropTargetKey = null;
	}

	async function onDrop(ev: DragEvent, block: (typeof blocks)[0]): Promise<void> {
		ev.preventDefault();
		dropTargetKey = null;
		const iso = weekStripDropDateIso(block);
		if (!iso || !ev.dataTransfer) return;
		const reminderUuid = ev.dataTransfer.getData(FULCRUM_REMINDER_MIME);
		if (reminderUuid) {
			const moved = await rescheduleReminderToDay(reminderBridge, reminders, reminderUuid, iso, onRemindersChanged);
			if (moved && block.dateIso) tasksViewFocusedIso.set(block.dateIso);
			return;
		}
		await handleTasksViewDateDrop(plugin, ev.dataTransfer, iso);
		if (block.dateIso) tasksViewFocusedIso.set(block.dateIso);
	}
</script>

<div class="fulcrum-tasks-week-strip" role="group" aria-label="Task counts by day">
	<div class="fulcrum-tasks-week-strip__names" aria-hidden="true">
		{#each blocks as block (block.key)}
			<span
				class="fulcrum-tasks-week-strip__name"
				class:fulcrum-tasks-week-strip__name--today={block.isToday}
				class:fulcrum-tasks-week-strip__name--focused={block.dateIso === focusedIso}
			>
				{block.dayName}
			</span>
		{/each}
	</div>
	<div class="fulcrum-tasks-week-strip__blocks">
		{#each blocks as block (block.key)}
			<button
				type="button"
				class="fulcrum-tasks-week-strip__block"
				class:fulcrum-tasks-week-strip__block--today={block.isToday}
				class:fulcrum-tasks-week-strip__block--focused={block.dateIso === focusedIso}
				class:fulcrum-tasks-week-strip__block--past={block.isPast}
				class:fulcrum-tasks-week-strip__block--future={block.isFuture}
				class:fulcrum-tasks-week-strip__block--unscheduled={block.isUnscheduled}
				class:fulcrum-tasks-week-strip__block--drop={dropTargetKey === block.key}
				on:click={() => onBlockClick(block)}
				on:dragover={(e) => onDragOver(e, block.key)}
				on:dragleave={() => onDragLeave(block.key)}
				on:drop={(e) => void onDrop(e, block)}
			>
				<span class="fulcrum-tasks-week-strip__label">{block.label}</span>
				<span class="fulcrum-tasks-week-strip__count">{block.count}</span>
			</button>
		{/each}
	</div>
</div>
