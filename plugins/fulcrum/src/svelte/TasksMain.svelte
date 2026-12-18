<script lang="ts">
	import {onDestroy, onMount} from "svelte";
	import {Platform} from "obsidian";
	import {daybookConnection} from "../daybook/connection";
	import {DaybookRemindersClient, type DaybookReminder} from "../daybook/reminders";
	import type {RemindersBridge} from "../conduit/remindersBridge";
	import type {WorkspaceLeaf} from "obsidian";
	import type {FulcrumHost} from "../fulcrum/pluginBridge";
	import type {TasksViewGroupBy, TasksViewColumnId} from "../fulcrum/settingsDefaults";
	import {indexRevision, settingsRevision} from "../fulcrum/stores";
	import {taskFromViewItemKey} from "../fulcrum/tasks/tasksViewModel";
	import {tasksViewSelectedKey, tasksViewSearch, tasksViewRemindersRefresh} from "../fulcrum/tasks/tasksViewStore";
	import {TasksForecastSettingsModal} from "../fulcrum/modals";
	import {fetchForecastCalendarRows} from "../fulcrum/tasks/forecastCalendar";
	import type {ForecastCalendarRow} from "../fulcrum/tasks/tasksViewModel";
	import type {AtomicNoteRow} from "../fulcrum/types";
	import {addDaysIso, todayLocalISODate} from "../fulcrum/utils/dates";
	import TasksCenterList from "./TasksCenterList.svelte";
	import TaskInspectorPanel from "./TaskInspectorPanel.svelte";
	import ReminderInspectorPanel from "./ReminderInspectorPanel.svelte";
	import TasksWeekStrip from "./TasksWeekStrip.svelte";
	import FulcrumLeafToolbar from "./FulcrumLeafToolbar.svelte";
	import WorldClocks from "./WorldClocks.svelte";

	export let plugin: FulcrumHost;
	export let hoverParentLeaf: WorkspaceLeaf | undefined = undefined;

	const INSPECTOR_WIDTH_LS = "fulcrum-tasks-inspector-w";
	const INSPECTOR_MIN = 240;
	const INSPECTOR_DEFAULT = 300;
	const CENTER_MIN = 280;
	const SPLIT_PX = 5;

	function readInspectorWidth(): number | null {
		if (typeof localStorage === "undefined") return null;
		try {
			const s = localStorage.getItem(INSPECTOR_WIDTH_LS);
			if (!s) return null;
			const n = Number.parseInt(s, 10);
			return Number.isFinite(n) && n >= INSPECTOR_MIN ? n : null;
		} catch {
			return null;
		}
	}

	let rootEl: HTMLDivElement | null = null;
	let inspectorWidthPx: number | null = readInspectorWidth();
	let forecastCalendarRows: ForecastCalendarRow[] = [];
	let calendarLoadId = 0;
	let horizonNotes: AtomicNoteRow[] = [];
	let notesLoadId = 0;

	function takeNotesLoadId(): number {
		notesLoadId += 1;
		return notesLoadId;
	}

	function takeCalendarLoadId(): number {
		calendarLoadId += 1;
		return calendarLoadId;
	}

	async function refreshForecastCalendars(): Promise<void> {
		const id = takeCalendarLoadId();
		const today = todayLocalISODate();
		const to = addDaysIso(today, plugin.settings.tasksViewFutureDays);
		try {
			const rows = await fetchForecastCalendarRows(plugin.settings, today, to);
			if (id === calendarLoadId) forecastCalendarRows = rows;
		} catch (e) {
			console.error(e);
			if (id === calendarLoadId) forecastCalendarRows = [];
		}
	}

	function openForecastSettings(): void {
		new TasksForecastSettingsModal(plugin.app, plugin, () => void refreshForecastCalendars()).open();
	}

	let reminders: DaybookReminder[] = [];
	let reminderBridge: RemindersBridge | null = null;
	let remindersLoadId = 0;
	let remindersError = "";
	let remindersTimer: number | undefined;
	let unsubRefresh: (() => void) | undefined;

	async function loadReminders(): Promise<void> {
		const id = ++remindersLoadId;
		const client = DaybookRemindersClient.fromConnection(daybookConnection(plugin.app, plugin.settings));
		if (!client) {
			reminders = [];
			return;
		}
		try {
			const rows = await client.reminders({status: "open"});
			if (id === remindersLoadId) {
				reminders = rows;
				remindersError = "";
			}
		} catch (e) {
			console.warn("Fulcrum: couldn't load reminders for the Tasks page", e);
			if (id === remindersLoadId) {
				reminders = [];
				remindersError = e instanceof Error ? e.message : String(e);
			}
		}
	}

	onMount(() => {
		if (Platform.isDesktopApp && plugin.settings.conduitEnabled) {
			void plugin
				.getRemindersBridge()
				.then((b) => {
					reminderBridge = b;
				})
				.catch(() => undefined);
		}
		void loadReminders();
		unsubRefresh = tasksViewRemindersRefresh.subscribe((n) => {
			if (n > 0) void loadReminders();
		});
		remindersTimer = window.setInterval(() => void loadReminders(), 60_000);
	});
	onDestroy(() => {
		if (remindersTimer !== undefined) window.clearInterval(remindersTimer);
		unsubRefresh?.();
	});

	onMount(() => {
		if (inspectorWidthPx != null) return;
		const applyDefault = (): void => {
			if (!rootEl) return;
			inspectorWidthPx = clampInspector(rootEl.getBoundingClientRect().width * 0.32);
		};
		applyDefault();
	});

	$: inspectorStyle =
		inspectorWidthPx != null
			? `--fulcrum-tasks-inspector-w: ${inspectorWidthPx}px`
			: `--fulcrum-tasks-inspector-w: minmax(${INSPECTOR_MIN}px, 32%)`;

	/** The right-hand properties panel only takes space while a task is selected. */
	$: selectedReminder = $tasksViewSelectedKey?.startsWith("reminder:")
		? reminders.find((r) => r.uuid === $tasksViewSelectedKey!.slice("reminder:".length)) ?? null
		: null;
	$: inspectorOpen =
		!!selectedReminder ||
		(void $indexRevision, !!taskFromViewItemKey(plugin.vaultIndex.getSnapshot().tasks, $tasksViewSelectedKey));

	$: sRev = $settingsRevision;
	$: groupBy = (void sRev, plugin.settings.tasksViewGroupBy);
	$: columns = (void sRev, plugin.settings.tasksViewColumns as TasksViewColumnId[]);
	$: iRev = $indexRevision;
	$: {
		void iRev;
		void sRev;
		void plugin.settings.forecastCalendarIds;
		void plugin.settings.remindersCalendarIds;
		void plugin.settings.forecastShowSystemCalendars;
		void plugin.settings.conduitEnabled;
		void plugin.settings.tasksViewFutureDays;
		void refreshForecastCalendars();
		const nid = takeNotesLoadId();
		void plugin.vaultIndex.getAllAtomicNotes(plugin.settings).then((rows) => {
			if (nid === notesLoadId) horizonNotes = rows;
		}).catch(() => {
			if (nid === notesLoadId) horizonNotes = [];
		});
	}

	function maxInspectorWidth(): number {
		if (!rootEl) return 480;
		const w = rootEl.getBoundingClientRect().width;
		return Math.max(INSPECTOR_MIN, w - SPLIT_PX - CENTER_MIN);
	}

	function clampInspector(w: number): number {
		return Math.min(Math.max(Math.round(w), INSPECTOR_MIN), maxInspectorWidth());
	}

	function persistInspector(w: number): void {
		try {
			localStorage.setItem(INSPECTOR_WIDTH_LS, String(w));
		} catch {
			/* ignore */
		}
	}

	function onSplitKeydown(ev: KeyboardEvent): void {
		if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
		ev.preventDefault();
		const delta = ev.key === "ArrowLeft" ? 16 : -16;
		const base = inspectorWidthPx ?? INSPECTOR_DEFAULT;
		inspectorWidthPx = clampInspector(base + delta);
		persistInspector(inspectorWidthPx);
	}

	function onSplitPointerDown(ev: PointerEvent): void {
		const handle = ev.currentTarget as HTMLElement;
		ev.preventDefault();
		handle.setPointerCapture(ev.pointerId);
		const aside = rootEl?.querySelector(".fulcrum-tasks-main__inspector");
		const startW =
			aside instanceof HTMLElement ? aside.getBoundingClientRect().width : INSPECTOR_MIN;
		const startX = ev.clientX;

		function move(e: PointerEvent): void {
			inspectorWidthPx = clampInspector(startW - (e.clientX - startX));
		}

		function up(e: PointerEvent): void {
			handle.releasePointerCapture(e.pointerId);
			window.removeEventListener("pointermove", move);
			window.removeEventListener("pointerup", up);
			window.removeEventListener("pointercancel", up);
			if (inspectorWidthPx != null) persistInspector(inspectorWidthPx);
		}

		window.addEventListener("pointermove", move);
		window.addEventListener("pointerup", up);
		window.addEventListener("pointercancel", up);
	}

	async function onGroupByChange(ev: Event): Promise<void> {
		const v = (ev.currentTarget as HTMLSelectElement).value as TasksViewGroupBy;
		await plugin.patchSettings({tasksViewGroupBy: v});
	}
</script>

<div bind:this={rootEl} class="fulcrum-tasks-main">
	<header class="fulcrum-pm__main-head fulcrum-tasks-main__head">
		<h1 class="fulcrum-pm__main-title">Tasks</h1>
		<label class="fulcrum-tasks-main__group-by">
			<span class="fulcrum-muted">Group</span>
			<select
				class="dropdown"
				aria-label="Group tasks by"
				value={groupBy}
				on:change={(e) => void onGroupByChange(e)}
			>
				<option value="day">Day</option>
				<option value="project">Project</option>
				<option value="tag">Tag</option>
			</select>
		</label>
		<input
			type="search"
			class="fulcrum-tasks-main__search"
			placeholder="Filter by title…"
			aria-label="Filter tasks by title"
			bind:value={$tasksViewSearch}
		/>
		<FulcrumLeafToolbar
			{plugin}
			showHorizonSettings
			onHorizonSettings={openForecastSettings}
		/>
	</header>

	<div class="fulcrum-tasks-main__body" class:fulcrum-tasks-main__body--no-inspector={!inspectorOpen} style={inspectorStyle}>
		<div class="fulcrum-tasks-main__center">
			<div class="fulcrum-tasks-main__center-top">
				<WorldClocks {plugin} />
				<TasksWeekStrip {plugin} {reminders} {reminderBridge} onRemindersChanged={loadReminders} />
			</div>
			{#if remindersError}
				<p class="fulcrum-muted">Reminders unavailable: {remindersError}</p>
			{/if}
			<TasksCenterList
				{plugin}
				{groupBy}
				{columns}
				{hoverParentLeaf}
				{forecastCalendarRows}
				{horizonNotes}
				{reminders}
				{reminderBridge}
				onRemindersChanged={loadReminders}
			/>
		</div>

		{#if inspectorOpen}
		<button
			type="button"
			class="fulcrum-tasks-main__split"
			aria-label="Resize inspector. Drag or use arrow keys."
			tabindex="0"
			on:pointerdown={onSplitPointerDown}
			on:keydown={onSplitKeydown}
		></button>

		<div class="fulcrum-tasks-main__inspector">
			{#if selectedReminder}
				<ReminderInspectorPanel {plugin} reminder={selectedReminder} bridge={reminderBridge} onChanged={loadReminders} />
			{:else}
				<TaskInspectorPanel {plugin} />
			{/if}
		</div>
		{/if}
	</div>
</div>
