<script lang="ts">
	import {onMount, tick} from "svelte";
	import type {WorkspaceLeaf} from "obsidian";
	import type {FulcrumHost} from "../fulcrum/pluginBridge";
	import type {TasksViewGroupBy, TasksViewColumnId} from "../fulcrum/settingsDefaults";
	import {indexRevision, settingsRevision, areaFilterState, viewProjectFilterPaths} from "../fulcrum/stores";
	import {isDoneStatus, parseDoneStatusSet} from "../fulcrum/settingsDefaults";
	import {buildAreaLifeModeMap, meetingPassesAreaFilter} from "../fulcrum/utils/areaFocusFilter";
	import {
		TASKS_VIEW_COLUMN_LABELS,
		buildTasksViewSections,
		gridTemplateForColumns,
		tasksViewItemKey,
	} from "../fulcrum/tasks/tasksViewModel";
	import {collectHorizonTasks} from "../fulcrum/tasks/horizonTasks";
	import type {TasksViewSection} from "../fulcrum/tasks/tasksViewModel";
	import {tasksViewFocusedIso, tasksViewSelectedKey, tasksViewSearch} from "../fulcrum/tasks/tasksViewStore";
	import {calendarTaskDragKey} from "../fulcrum/calendar/calendarTaskSchedule";
	import TasksListRow from "./TasksListRow.svelte";
	import TasksInfoRow from "./TasksInfoRow.svelte";
	import {handleTasksViewTaskDrop, tasksViewDragOver} from "../fulcrum/tasks/tasksViewDnD";
	import {FULCRUM_CALENDAR_TASK_MIME, findTaskByDragKey} from "../fulcrum/calendar/calendarTaskSchedule";
	import type {ForecastCalendarRow} from "../fulcrum/tasks/tasksViewModel";
	import {showFulcrumProjectCardContextMenu} from "../fulcrum/projectCardContextMenu";
	import type {AtomicNoteRow} from "../fulcrum/types";
	import type {DaybookReminder} from "../daybook/reminders";
	import type {RemindersBridge} from "../conduit/remindersBridge";
	import {Notice} from "obsidian";
	import TasksReminderRow from "./TasksReminderRow.svelte";
	import {nestReminderItems} from "../fulcrum/tasks/nestReminders";
	import {matchesTasksSearch} from "../fulcrum/tasks/tasksSearch";
	import {FULCRUM_REMINDER_MIME} from "../fulcrum/tasks/reminderDrop";
	import {rescheduleReminderToDay} from "../fulcrum/tasks/rescheduleReminder";
	import {projectsByReminderList} from "../daybook/reminderCard";

	export let plugin: FulcrumHost;
	export let groupBy: TasksViewGroupBy;
	export let columns: TasksViewColumnId[];
	export let hoverParentLeaf: WorkspaceLeaf | undefined = undefined;
	/** System calendar rows merged into day sections (Phase 2). */
	export let forecastCalendarRows: ForecastCalendarRow[] = [];
	/** Vault notes for the day agenda; calendar/meeting copies are dropped when they match. */
	export let horizonNotes: AtomicNoteRow[] = [];
	/** Open Apple Reminders (Daybook mirror); shown in the day view. */
	export let reminders: DaybookReminder[] = [];
	export let reminderBridge: RemindersBridge | null = null;
	export let onRemindersChanged: () => void | Promise<void> = () => {};

	const COLLAPSED_LS = "fulcrum-tasks-collapsed";

	let snapshot = plugin.vaultIndex.getSnapshot();
	/** `true` = collapsed; omitted = use section default. */
	let collapsedByKey: Record<string, boolean> = {};
	let dropSectionKey: string | null = null;
	const sectionEls = new Map<string, HTMLElement>();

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
	$: search = $tasksViewSearch;
	$: filteredTasks = collectHorizonTasks(
		snapshot,
		plugin.settings,
		areaFilter,
		lifeModeMap,
		doneTask,
		selectedProjectPaths,
	).filter((t) => matchesTasksSearch(t.title, search));
	$: filteredMeetings =
		groupBy === "day" && plugin.settings.forecastShowVaultMeetings
			? snapshot.meetings.filter((m) =>
					meetingPassesAreaFilter(m, snapshot, areaFilter, lifeModeMap),
				)
			: [];
	$: filteredNotes =
		groupBy === "day"
			? horizonNotes.filter((n) => {
					if (!n.projectFile) return true;
					return meetingPassesAreaFilter(
						{file: n.file, projectFile: n.projectFile, title: n.entryTitle},
						snapshot,
						areaFilter,
						lifeModeMap,
					);
				})
			: [];
	$: sections = buildTasksViewSections(filteredTasks, snapshot, plugin.settings, groupBy, {
		meetings: filteredMeetings,
		calendarEvents: forecastCalendarRows.filter((c) => matchesTasksSearch(c.title, search)),
		notes: filteredNotes,
		reminders: groupBy === "day" ? reminders.filter((r) => matchesTasksSearch(r.title, search)) : [],
	});
	$: reminderProjects = projectsByReminderList(plugin.app, plugin.settings, snapshot.projects);
	function projectNameForList(listUuid: string, listName: string): string {
		return reminderProjects.get(listUuid)?.name ?? listName;
	}
	$: selectedKey = $tasksViewSelectedKey;
	$: gridCols = gridTemplateForColumns(columns);

	onMount(() => {
		try {
			const raw = localStorage.getItem(COLLAPSED_LS);
			if (!raw) return;
			const keys = JSON.parse(raw) as string[];
			const next: Record<string, boolean> = {};
			for (const k of keys) {
				if (k.startsWith("!")) next[k.slice(1)] = false;
				else next[k] = true;
			}
			collapsedByKey = next;
		} catch {
			/* ignore */
		}
	});

	function sectionCollapsed(key: string, section: TasksViewSection): boolean {
		return key in collapsedByKey
			? collapsedByKey[key]!
			: section.defaultExpanded === false;
	}

	function toggleSection(key: string, section: TasksViewSection): void {
		const next = {...collapsedByKey, [key]: !sectionCollapsed(key, section)};
		collapsedByKey = next;
		try {
			const stored = Object.entries(next).map(([k, v]) => (v ? k : `!${k}`));
			localStorage.setItem(COLLAPSED_LS, JSON.stringify(stored));
		} catch {
			/* ignore */
		}
	}

	function onSelectRow(key: string): void {
		tasksViewSelectedKey.set(key);
	}

	async function scrollToFocused(iso: string | null): Promise<void> {
		if (!iso || groupBy !== "day") return;
		await tick();
		const el = sectionEls.get(iso);
		el?.scrollIntoView({block: "nearest", behavior: "smooth"});
	}

	$: void scrollToFocused($tasksViewFocusedIso);

	function onSectionDragOver(ev: DragEvent, key: string): void {
		tasksViewDragOver(ev);
		if (ev.dataTransfer?.types.includes(FULCRUM_REMINDER_MIME)) {
			ev.preventDefault();
			ev.dataTransfer.dropEffect = "move";
		}
		if (ev.defaultPrevented) dropSectionKey = key;
	}

	async function onSectionDrop(ev: DragEvent, section: TasksViewSection): Promise<void> {
		ev.preventDefault();
		dropSectionKey = null;
		const reminderUuid = ev.dataTransfer?.getData(FULCRUM_REMINDER_MIME);
		if (reminderUuid) {
			await dropReminder(reminderUuid, section);
			return;
		}
		const raw = ev.dataTransfer?.getData(FULCRUM_CALENDAR_TASK_MIME);
		if (!raw) return;
		const task = findTaskByDragKey(snapshot.tasks, raw);
		if (!task) return;
		await handleTasksViewTaskDrop(plugin, task, section, groupBy);
	}

	async function dropReminder(uuid: string, section: TasksViewSection): Promise<void> {
		if (groupBy !== "day" || !section.dropDateIso) return;
		await rescheduleReminderToDay(reminderBridge, reminders, uuid, section.dropDateIso, onRemindersChanged);
	}

	function registerSection(node: HTMLElement, key: string): {destroy: () => void} {
		sectionEls.set(key, node);
		return {
			destroy() {
				sectionEls.delete(key);
			},
		};
	}

	function onSectionContextMenu(ev: MouseEvent, section: TasksViewSection): void {
		const projectPath = section.dropProjectPath;
		if (!projectPath) return;
		const p = snapshot.projects.find((x) => x.file.path === projectPath);
		if (!p) return;
		showFulcrumProjectCardContextMenu(ev, plugin, p, hoverParentLeaf);
	}
</script>

<div class="fulcrum-tasks-center">
	<div
		class="fulcrum-tasks-center__header-row"
		style={`grid-template-columns: ${gridCols}`}
		aria-hidden="true"
	>
		<span class="fulcrum-tasks-center__head-cell"></span>
		{#each columns as col (col)}
			<span class="fulcrum-tasks-center__head-cell">{TASKS_VIEW_COLUMN_LABELS[col]}</span>
		{/each}
	</div>

	{#if sections.length === 0}
		<p class="fulcrum-muted fulcrum-tasks-center__empty">{search.trim() ? "Nothing matches your search." : "No open tasks match your filters."}</p>
	{:else}
		{#each sections as section (section.key)}
			{@const collapsed =
				section.key in collapsedByKey
					? collapsedByKey[section.key]
					: section.defaultExpanded === false}
			<section
				class="fulcrum-tasks-center__section"
				use:registerSection={section.key}
				on:dragover={(e) => onSectionDragOver(e, section.key)}
				on:dragleave={(e) => {
					if (dropSectionKey === section.key && !e.currentTarget.contains(e.relatedTarget)) dropSectionKey = null;
				}}
				on:drop={(e) => void onSectionDrop(e, section)}
			>
				<button
					type="button"
					class="fulcrum-tasks-center__section-head"
					class:fulcrum-tasks-center__section-head--drop={dropSectionKey === section.key}
					style={`grid-template-columns: ${gridCols}`}
					aria-expanded={!collapsed}
					on:click={() => toggleSection(section.key, section)}
					on:dragover={(e) => onSectionDragOver(e, section.key)}
					on:dragleave={() => {
						if (dropSectionKey === section.key) dropSectionKey = null;
					}}
					on:drop={(e) => void onSectionDrop(e, section)}
					on:contextmenu={(e) => onSectionContextMenu(e, section)}
				>
					<span
						class="fulcrum-tasks-center__section-chevron"
						class:fulcrum-tasks-center__section-chevron--collapsed={collapsed}
						aria-hidden="true"
					>▾</span>
					<span class="fulcrum-tasks-center__section-title">
						{section.label}
						<span class="fulcrum-muted"> ({section.items.length})</span>
					</span>
				</button>
				{#if !collapsed}
					<div class="fulcrum-tasks-center__rows">
						{#each nestReminderItems(section.items, reminders) as nested (tasksViewItemKey(nested.item))}
							{@const row = nested.item}
							{#if row.kind === "task"}
								<TasksListRow
									{plugin}
									task={row.task}
									occurrenceDateIso={row.occurrenceDateIso}
									isGhostOccurrence={row.isGhostOccurrence ?? false}
									{columns}
									{doneTask}
									{hoverParentLeaf}
									selected={selectedKey === tasksViewItemKey(row)}
									on:select={(e) => onSelectRow(e.detail)}
								/>
							{:else if row.kind === "reminder"}
								<TasksReminderRow
									{plugin}
									reminder={row.reminder}
									depth={nested.depth}
									{columns}
									{projectNameForList}
									project={reminderProjects.get(row.reminder.list_uuid) ?? null}
									bridge={reminderBridge}
									selected={selectedKey === tasksViewItemKey(row)}
									on:select={(e) => onSelectRow(e.detail)}
									onChanged={onRemindersChanged}
								/>
							{:else}
								<TasksInfoRow {plugin} item={row} />
							{/if}
						{/each}
					</div>
				{/if}
			</section>
		{/each}
	{/if}
</div>
