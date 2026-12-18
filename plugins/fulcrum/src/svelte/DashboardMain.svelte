<script lang="ts">
	import type {WorkspaceLeaf} from "obsidian";
	import {Menu, Platform} from "obsidian";
	import {onDestroy, onMount} from "svelte";
	import {daybookConnection} from "../daybook/connection";
	import {DaybookRemindersClient, type DaybookReminder} from "../daybook/reminders";
	import {projectsByReminderList, renderReminderCards} from "../daybook/reminderCard";
	import type {RemindersBridge} from "../conduit/remindersBridge";
	import type {FulcrumHost} from "../fulcrum/pluginBridge";
	import type {IndexedMeeting} from "../fulcrum/types";
	import {areaFilterState, indexRevision, settingsRevision, timerRevision, calendarTaskDragActive, setCalendarTaskDragActive} from "../fulcrum/stores";
	import {
		buildAreaLifeModeMap,
		filterProjectsByAreaFocus,
		meetingPassesAreaFilter,
		projectPassesAreaFilter,
		taskPassesAreaFilter,
	} from "../fulcrum/utils/areaFocusFilter";
	import {
		isDoneStatus,
		parseDoneStatusSet,
		parseTaskStatusChoices,
		DASHBOARD_ACTIVITY_MAX_DAYS,
		DASHBOARD_ACTIVITY_MAX_ROWS,
	} from "../fulcrum/settingsDefaults";
	import type {IndexedProject} from "../fulcrum/types";
	import {
		todayLocalISODate,
		formatTrackedMinutesShort,
		taskHasDateOn,
		taskIsPastOpen,
	} from "../fulcrum/utils/dates";
	import {
		toISODate,
		formatDayShort,
		dashboardMeetingGridDates,
		loadDashboardWeekSpan,
		saveDashboardWeekSpan,
		loadDashboardWeekAnchor,
		saveDashboardWeekAnchor,
		loadDashboardWeekShowTasks,
		saveDashboardWeekShowTasks,
		type DashboardWeekSpan,
		type DashboardWeekAnchor,
	} from "../fulcrum/utils/calendarGrid";
	import {resolveProjectAccentCss} from "../fulcrum/utils/projectVisual";
	import {
		buildAggregatedActivityRows,
		type ActivityRowModel,
	} from "../fulcrum/utils/projectActivity";
	import {
		loadDashboardProjectHealthInputs,
		buildProjectHealthSummaries,
		buildDashboardStatTiles,
		summaryMatchesStatFilter,
		type ProjectHealthSummary,
		type DashboardStatTiles as DashboardStatTilesData,
		type StatFilterKey,
	} from "../fulcrum/utils/dashboardProjectHealth";
	import DashboardStatTiles from "./DashboardStatTiles.svelte";
	import {
		calendarEventKey,
		projectColorMap,
		taskToCalendarEvent,
		type CalendarEvent,
	} from "../fulcrum/utils/calendarEvents";
	import {handleTasksViewDateDrop, tasksViewDragOver} from "../fulcrum/tasks/tasksViewDnD";
	import {
		FULCRUM_CALENDAR_TASK_MIME,
		calendarTaskDragKey,
	} from "../fulcrum/calendar/calendarTaskSchedule";
	import {showFulcrumTaskContextMenu} from "../fulcrum/taskContextMenu";
	import TaskCard from "./TaskCard.svelte";
	import CalendarEventChip from "./CalendarEventChip.svelte";
	import {loadActivityFeedPreviews} from "../fulcrum/loadActivityFeedPreviews";
	import DashboardActivityFeed from "./DashboardActivityFeed.svelte";
	import DashboardProjectsSection from "./DashboardProjectsSection.svelte";
	import TaskSectionHead from "./TaskSectionHead.svelte";
	import GanttMain from "./GanttMain.svelte";
	import FulcrumDateNavToolbar from "./shared/FulcrumDateNavToolbar.svelte";
	import DashboardActiveTimers from "./DashboardActiveTimers.svelte";
	import WorldClocks from "./WorldClocks.svelte";

	export let plugin: FulcrumHost;
	export let hoverParentLeaf: WorkspaceLeaf | undefined = undefined;

	let snapshot = plugin.vaultIndex.getSnapshot();
	$: rev = $indexRevision;
	$: {
		void rev;
		snapshot = plugin.vaultIndex.getSnapshot();
	}

	$: sRev = $settingsRevision;
	$: doneTask = parseDoneStatusSet(plugin.settings.taskDoneStatuses);

	$: areaFilter = $areaFilterState;
	$: lifeModeMap = buildAreaLifeModeMap(snapshot.areas, {
		projects: snapshot.projects,
		app: plugin.app,
		typeField: plugin.settings.typeField,
		areaTypeValue: plugin.settings.areaTypeValue,
		settings: plugin.settings,
	});

	$: todayIso = todayLocalISODate();
	$: areaTaskOpts = {includeUnlinked: true as const};
	$: openAreaTasks = snapshot.tasks.filter(
		(t) =>
			!isDoneStatus(t.status, doneTask) &&
			taskPassesAreaFilter(t, snapshot, areaFilter, lifeModeMap, areaTaskOpts),
	);
	$: overdueTasks = openAreaTasks.filter((t) => taskIsPastOpen(t, todayIso));
	$: todayTasks = openAreaTasks.filter((t) => taskHasDateOn(t, todayIso));
	/** 0 = anchor week containing today; ±1 = adjacent periods. */
	let weekOffset = 0;
	let weekSpan: DashboardWeekSpan = loadDashboardWeekSpan();
	let weekAnchor: DashboardWeekAnchor = loadDashboardWeekAnchor();
	let weekShowTasks = loadDashboardWeekShowTasks();
	let weekDropTargetIso: string | null = null;
	$: taskDragActive = $calendarTaskDragActive;

	$: meetingGridDays = ((): {iso: string; dayLabel: string; dayNum: string}[] => {
		void sRev;
		void weekOffset;
		void weekSpan;
		void weekAnchor;
		return dashboardMeetingGridDates({
			span: weekSpan,
			anchor: weekAnchor,
			weekOffset,
		}).map((d) => ({
			iso: toISODate(d),
			dayLabel: formatDayShort(d),
			dayNum: String(d.getDate()),
		}));
	})();

	$: meetingsByDate = ((): Map<string, IndexedMeeting[]> => {
		if (meetingGridDays.length === 0) return new Map();
		const startIso = meetingGridDays[0]!.iso;
		const endIso = meetingGridDays[meetingGridDays.length - 1]!.iso;
		const m = new Map<string, IndexedMeeting[]>();
		for (const mt of snapshot.meetings) {
			if (!meetingPassesAreaFilter(mt, snapshot, areaFilter, lifeModeMap)) continue;
			const key = mt.date?.slice(0, 10) ?? "";
			if (!key || key.length < 10) continue;
			if (key < startIso || key > endIso) continue;
			const cur = m.get(key) ?? [];
			cur.push(mt);
			m.set(key, cur);
		}
		for (const [, arr] of m) {
			arr.sort((a, b) => (a.date ?? "").localeCompare(b.date ?? ""));
		}
		return m;
	})();

	$: projectColors = projectColorMap(snapshot.projects);

	/** Open tasks for the visible week (due or scheduled), untimed first then by time. */
	$: dueTasksByDate = ((): Map<string, {untimed: CalendarEvent[]; timed: CalendarEvent[]}> => {
		const out = new Map<string, {untimed: CalendarEvent[]; timed: CalendarEvent[]}>();
		if (!weekShowTasks || meetingGridDays.length === 0) return out;
		const startIso = meetingGridDays[0]!.iso;
		const endIso = meetingGridDays[meetingGridDays.length - 1]!.iso;
		for (const t of snapshot.tasks) {
			if (isDoneStatus(t.status, doneTask)) continue;
			if (!taskPassesAreaFilter(t, snapshot, areaFilter, lifeModeMap, areaTaskOpts)) continue;
			for (const ev of taskToCalendarEvent(
				t,
				() => plugin.openIndexedTask(t, hoverParentLeaf),
				projectColors,
			)) {
				if (ev.dateIso < startIso || ev.dateIso > endIso) continue;
				const bucket = out.get(ev.dateIso) ?? {untimed: [], timed: []};
				if (ev.startMinutes == null) bucket.untimed.push(ev);
				else bucket.timed.push(ev);
				out.set(ev.dateIso, bucket);
			}
		}
		for (const bucket of out.values()) {
			bucket.timed.sort((a, b) => (a.startMinutes ?? 0) - (b.startMinutes ?? 0));
		}
		return out;
	})();

	function dueTasksForDay(iso: string): {untimed: CalendarEvent[]; timed: CalendarEvent[]} {
		return dueTasksByDate.get(iso) ?? {untimed: [], timed: []};
	}

	$: pastDueTasks = overdueTasks;

	// Apple Reminders (Daybook mirror): open ones due today / before today, shown next to task notes.
	let reminderRowsAll: DaybookReminder[] = [];
	let reminderBridge: RemindersBridge | null = null;
	let reminderLoadId = 0;
	let reminderError = "";
	let reminderTimer: number | undefined;
	$: reminderProjects = projectsByReminderList(plugin.app, plugin.settings, snapshot.projects);
	/** Same area focus as tasks: a reminder follows the project its list is linked to; unlinked ones always show. */
	$: areaReminders = reminderRowsAll.filter((r) => {
		const proj = reminderProjects.get(r.list_uuid);
		return !proj || projectPassesAreaFilter(proj, areaFilter, lifeModeMap);
	});
	$: todayReminders = areaReminders.filter((r) => !r.completed && r.due_date === todayIso);
	$: pastDueReminders = areaReminders.filter((r) => !r.completed && !!r.due_date && r.due_date < todayIso);

	async function loadDashboardReminders(): Promise<void> {
		const id = ++reminderLoadId;
		const client = DaybookRemindersClient.fromConnection(daybookConnection(plugin.app, plugin.settings));
		if (!client) {
			reminderRowsAll = [];
			return;
		}
		try {
			const rows = await client.reminders({dueTo: todayLocalISODate(), status: "open"});
			if (id === reminderLoadId) {
				reminderRowsAll = rows;
				reminderError = "";
			}
		} catch (e) {
			console.warn("Fulcrum: couldn't load reminders for the dashboard", e);
			if (id === reminderLoadId) {
				reminderRowsAll = [];
				reminderError = e instanceof Error ? e.message : String(e);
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
		void loadDashboardReminders();
		reminderTimer = window.setInterval(() => void loadDashboardReminders(), 60_000);
	});
	onDestroy(() => {
		if (reminderTimer !== undefined) window.clearInterval(reminderTimer);
	});

	function reminderCards(node: HTMLElement, params: {rows: DaybookReminder[]}) {
		const render = (rows: DaybookReminder[]) =>
			renderReminderCards(
				node,
				rows,
				{
					app: plugin.app,
					host: plugin,
					bridge: reminderBridge,
					projects: reminderProjects,
					showProject: true,
					openProject: (p) => void plugin.openProjectSummary(p.file.path),
					compact: true,
					onChanged: loadDashboardReminders,
				},
				{sections: false},
			);
		render(params.rows);
		return {
			update(next: {rows: DaybookReminder[]}) {
				render(next.rows);
			},
		};
	}

	let aggregatedActivity: ActivityRowModel[] = [];
	let healthSummaries: ProjectHealthSummary[] = [];
	let statTiles: DashboardStatTilesData = {
		activeCount: 0,
		blockedCount: 0,
		quietCount: 0,
		dueSoonOrOverdueCount: 0,
		needsReviewCount: 0,
		activityThisWeekCount: 0,
	};
	let aggregatedActivityLoadId = 0;
	let activeStatFilter: StatFilterKey | null = null;

	let todayTasksSection: HTMLElement | undefined;
	let pastDueTasksSection: HTMLElement | undefined;

	function jumpToTasks(which: "today" | "overdue"): void {
		(which === "today" ? todayTasksSection : pastDueTasksSection)?.scrollIntoView({
			behavior: "smooth",
			block: "start",
		});
	}

	function onSelectStatFilter(key: StatFilterKey | null): void {
		activeStatFilter = activeStatFilter === key ? null : key;
	}

	$: filteredHealthSummaries = activeStatFilter
		? healthSummaries.filter((s) => summaryMatchesStatFilter(s, activeStatFilter!))
		: healthSummaries;

	function takeAggregatedActivityLoadId(): number {
		aggregatedActivityLoadId += 1;
		return aggregatedActivityLoadId;
	}

	/**
	 * The rollup load runs from this function, not inline in the `$:` block: Svelte counts every variable a
	 * block reads (even inside a nested closure) as a dependency, and this assigns `aggregatedActivity` and
	 * the load id. Inline, each finished load re-triggered the block, forever.
	 */
	async function runRollupLoad(active: IndexedProject[], loadId: number): Promise<void> {
		const valid = await loadDashboardProjectHealthInputs(plugin, plugin.settings, active);
		if (loadId !== aggregatedActivityLoadId) return;
		const days = Math.min(
			DASHBOARD_ACTIVITY_MAX_DAYS,
			Math.max(1, plugin.settings.globalActivityDisplayDays ?? DASHBOARD_ACTIVITY_MAX_DAYS),
		);
		const segments = plugin.timer.timeSegmentsByProject();
		const withTime = valid.map((v) => ({...v, timeSegments: segments.get(v.rollup.project.file.path) ?? []}));
		const rows = buildAggregatedActivityRows(withTime, {
			doneTask,
			openPath: openFile,
			openTask: (t) => plugin.openIndexedTask(t, hoverParentLeaf),
			openProject: (path) => openFile(path),
			formatTracked: formatTrackedMinutesShort,
			lastNDaysMs: days * 86400000,
			openTimeSegment: (seg) => plugin.timer.editTimeSegment(seg),
			continueTimeSegment: (seg) => plugin.timer.continueTimeSegment(seg),
		}).slice(0, DASHBOARD_ACTIVITY_MAX_ROWS);
		const summaries = buildProjectHealthSummaries(valid, plugin.settings);
		aggregatedActivity = rows;
		healthSummaries = summaries;
		statTiles = buildDashboardStatTiles(summaries, rows);
	}

	/** Single shared rollup load: stats, the project-health grid, and the activity feed all derive from it. */
	$: {
		void rev;
		void sRev;
		void areaFilter;
		void lifeModeMap;
		void $timerRevision;
		const active = filterProjectsByAreaFocus(
			plugin.vaultIndex.getActiveProjects(plugin.settings),
			areaFilter,
			lifeModeMap,
		);
		void runRollupLoad(active, takeAggregatedActivityLoadId());
	}

	let dashActivityPreviews: Record<string, string> = {};

	$: dashActivityFeedKey =
		aggregatedActivity.length > 0
			? `${rev}\u0000${aggregatedActivity.map((r) => r.id).join("\u0000")}\u0000${plugin.settings.atomicNoteEntryField}`
			: "";

	$: if (dashActivityFeedKey) {
		const key = dashActivityFeedKey;
		const rows = aggregatedActivity;
		const vault = plugin.app.vault;
		const entryField = plugin.settings.atomicNoteEntryField;
		void loadActivityFeedPreviews(vault, rows, entryField, plugin.settings.projectLogPreviewMaxLines).then((m) => {
			if (key !== dashActivityFeedKey) return;
			dashActivityPreviews = m;
		});
	} else {
		dashActivityPreviews = {};
	}

	function openFile(path: string): void {
		plugin.openLinkedNoteFromFulcrum(path, hoverParentLeaf);
	}

	function openProjectSummary(path: string): void {
		void plugin.openProjectSummary(path);
	}

	/** Short time label for calendar event blocks (local). */
	function meetingTimeLabel(m: IndexedMeeting): string {
		const raw = m.date?.trim() ?? "";
		if (raw.length > 10) {
			const ms = Date.parse(raw);
			if (!Number.isNaN(ms)) {
				return new Intl.DateTimeFormat(undefined, {
					hour: "numeric",
					minute: "2-digit",
				}).format(ms);
			}
		}
		return "";
	}

	function meetingAccent(m: IndexedMeeting): string {
		const path = m.projectFile?.path;
		if (!path) return resolveProjectAccentCss(undefined);
		const proj = snapshot.projects.find((p) => p.file.path === path);
		return resolveProjectAccentCss(proj?.color);
	}

	function dashboardWeekPrev(): void {
		weekOffset -= 1;
	}

	function dashboardWeekThis(): void {
		weekOffset = 0;
	}

	function dashboardWeekNext(): void {
		weekOffset += 1;
	}

	function toggleDashboardWeekTasks(): void {
		weekShowTasks = !weekShowTasks;
		saveDashboardWeekShowTasks(weekShowTasks);
	}

	function onWeekDayDragOver(ev: DragEvent, iso: string): void {
		tasksViewDragOver(ev);
		if (ev.defaultPrevented) weekDropTargetIso = iso;
	}

	function onWeekDayDragLeave(ev: DragEvent, iso: string): void {
		const rel = ev.relatedTarget as Node | null;
		const zone = ev.currentTarget as HTMLElement;
		if (rel && zone.contains(rel)) return;
		if (weekDropTargetIso === iso) weekDropTargetIso = null;
	}

	async function onWeekDayDrop(ev: DragEvent, iso: string): Promise<void> {
		ev.preventDefault();
		ev.stopPropagation();
		weekDropTargetIso = null;
		if (!ev.dataTransfer) return;
		const ok = await handleTasksViewDateDrop(plugin, ev.dataTransfer, iso);
		if (ok && !weekShowTasks) {
			weekShowTasks = true;
			saveDashboardWeekShowTasks(true);
		}
	}

	function onWeekTaskContextMenu(ev: MouseEvent, e: CalendarEvent): void {
		if (e.kind !== "task" || !e.task) return;
		showFulcrumTaskContextMenu(ev, plugin, e.task, hoverParentLeaf);
	}

	function onWeekTaskDragStart(ev: DragEvent, e: CalendarEvent): void {
		if (!e.task || !ev.dataTransfer) return;
		ev.dataTransfer.setData(FULCRUM_CALENDAR_TASK_MIME, calendarTaskDragKey(e.task));
		ev.dataTransfer.effectAllowed = "move";
		setCalendarTaskDragActive(true);
	}

	function onWeekTaskDragEnd(): void {
		setCalendarTaskDragActive(false);
	}

	function openDashboardWeekMenu(ev: MouseEvent): void {
		const menu = new Menu();
		menu.addItem((item) => {
			item.setTitle("Work Week");
			item.setChecked(weekSpan === "workWeek");
			item.onClick(() => {
				weekSpan = "workWeek";
				saveDashboardWeekSpan(weekSpan);
			});
		});
		menu.addItem((item) => {
			item.setTitle("Full Week");
			item.setChecked(weekSpan === "fullWeek");
			item.onClick(() => {
				weekSpan = "fullWeek";
				saveDashboardWeekSpan(weekSpan);
			});
		});
		menu.addSeparator();
		menu.addItem((item) => {
			item.setTitle("Start on Monday");
			item.setChecked(weekAnchor === "startMonday");
			item.onClick(() => {
				weekAnchor = "startMonday";
				saveDashboardWeekAnchor(weekAnchor);
			});
		});
		menu.addItem((item) => {
			item.setTitle("Start Today");
			item.setChecked(weekAnchor === "startToday");
			item.onClick(() => {
				weekAnchor = "startToday";
				saveDashboardWeekAnchor(weekAnchor);
			});
		});
		menu.showAtMouseEvent(ev);
	}
</script>

<section class="fulcrum-section">
	<WorldClocks {plugin} />
	<DashboardStatTiles
		tiles={statTiles}
		activeFilter={activeStatFilter}
		onSelectFilter={onSelectStatFilter}
		tasksDueToday={todayTasks.length + todayReminders.length}
		overdueTasks={pastDueTasks.length + pastDueReminders.length}
		onJumpToTasks={jumpToTasks}
	/>
</section>
<DashboardActiveTimers {plugin} />

<div class="fulcrum-dash-split">
	<div class="fulcrum-dash-split__main">
<section class="fulcrum-section">
	<div
		class="fulcrum-dashboard-meetings-scroll"
		class:fulcrum-dashboard-meetings--task-drag-active={taskDragActive}
	>
		<div class="fulcrum-dashboard-meetings-week">
			<div class="fulcrum-dashboard-meetings-nav" role="toolbar" aria-label="Week navigation">
				<div class="fulcrum-dashboard-meetings-nav__lead" aria-hidden="true"></div>
				<div class="fulcrum-dashboard-meetings-nav__controls">
					<FulcrumDateNavToolbar
						title=""
						prevAriaLabel="Previous week"
						nextAriaLabel="Next week"
						todayVariant="dot"
						todayAriaLabel="This week"
						todayTitle="This week"
						onPrev={dashboardWeekPrev}
						onNext={dashboardWeekNext}
						onToday={dashboardWeekThis}
						className="fulcrum-dashboard-meetings-nav__toolbar"
					>
						<div slot="trailing" class="fulcrum-dashboard-meetings-nav__trailing">
							<button
								type="button"
								class="fulcrum-calendar__layer fulcrum-dashboard-meetings-nav__tasks-toggle"
								class:fulcrum-calendar__layer--on={weekShowTasks}
								aria-pressed={weekShowTasks}
								aria-label={weekShowTasks ? "Hide tasks on week grid" : "Show tasks on week grid"}
								title={weekShowTasks ? "Hide tasks" : "Show tasks"}
								on:click={toggleDashboardWeekTasks}
							>
								Tasks
							</button>
							<button
								type="button"
								class="fulcrum-dashboard-meetings-nav__btn fulcrum-dashboard-meetings-nav__btn--more"
								aria-label="Week display options"
								title="Week display options"
								on:click={openDashboardWeekMenu}
							>
								⋯
							</button>
						</div>
					</FulcrumDateNavToolbar>
				</div>
			</div>
			<div
				class="fulcrum-dashboard-meetings-grid"
				role="grid"
				aria-label="Meetings by day"
				style={`--fulcrum-dashboard-meeting-cols: ${meetingGridDays.length}`}
			>
			{#each meetingGridDays as {iso, dayLabel, dayNum}}
				{@const dayMeetings = meetingsByDate.get(iso) ?? []}
				{@const dayTasks = dueTasksForDay(iso)}
				{@const hasContent =
					dayMeetings.length > 0 ||
					(weekShowTasks && (dayTasks.untimed.length > 0 || dayTasks.timed.length > 0))}
				{@const isToday = iso === todayLocalISODate()}
				<div
					class="fulcrum-dashboard-meetings__day-col"
					class:fulcrum-dashboard-meetings__day-col--today={isToday}
					class:fulcrum-calendar__drop-target--droppable={taskDragActive}
					class:fulcrum-calendar__drop-target--active={weekDropTargetIso === iso}
					role="gridcell"
					data-date={iso}
					data-drop-target=""
					on:dragover={(e) => onWeekDayDragOver(e, iso)}
					on:dragleave={(e) => onWeekDayDragLeave(e, iso)}
					on:drop={(e) => void onWeekDayDrop(e, iso)}
				>
					<div class="fulcrum-dashboard-meetings__day-head">
						<span class="fulcrum-dashboard-meetings__day-name">{dayLabel}</span>
						<span class="fulcrum-dashboard-meetings__day-num">{dayNum}</span>
					</div>
					<div class="fulcrum-dashboard-meetings__day-events">
						{#if !hasContent}
							<span class="fulcrum-muted fulcrum-dashboard-meetings__empty">—</span>
						{:else}
							{#if weekShowTasks}
								{#each dayTasks.untimed as e (calendarEventKey(e))}
									<CalendarEventChip
										event={e}
										onDragStart={onWeekTaskDragStart}
										onDragEnd={onWeekTaskDragEnd}
										onContextMenu={onWeekTaskContextMenu}
									/>
								{/each}
								{#each dayTasks.timed as e (calendarEventKey(e))}
									<CalendarEventChip
										event={e}
										onDragStart={onWeekTaskDragStart}
										onDragEnd={onWeekTaskDragEnd}
										onContextMenu={onWeekTaskContextMenu}
									/>
								{/each}
							{/if}
							{#each dayMeetings as m (m.file.path)}
								{@const tlabel = meetingTimeLabel(m)}
								{@const accent = meetingAccent(m)}
								<button
									type="button"
									class="fulcrum-dashboard-meetings__event"
									style={`--fulcrum-cal-event-accent: ${accent}`}
									on:click={() => openFile(m.file.path)}
								>
									<span class="fulcrum-dashboard-meetings__event-title">
										{m.title?.trim() || m.file.basename.replace(/\.md$/i, "")}
									</span>
									<span class="fulcrum-dashboard-meetings__event-time">
										{tlabel || "All day"}
									</span>
								</button>
							{/each}
						{/if}
					</div>
				</div>
			{/each}
			</div>
		</div>
	</div>
</section>

		<DashboardProjectsSection
			{plugin}
			{hoverParentLeaf}
			healthSummaries={filteredHealthSummaries}
			areas={snapshot.areas}
		/>
	</div>
	<aside class="fulcrum-dash-split__side" aria-label="Activity">
		<section class="fulcrum-section fulcrum-dash-activity">
			<div class="fulcrum-dash-activity__head">
				<h2>Activity</h2>
				<span class="fulcrum-muted fulcrum-dash-activity__count">{statTiles.activityThisWeekCount} this week</span>
			</div>
			<DashboardActivityFeed rows={aggregatedActivity} {plugin} {hoverParentLeaf} previews={dashActivityPreviews} />
		</section>
	</aside>
</div>

<section class="fulcrum-section" bind:this={todayTasksSection}>
	<TaskSectionHead title="Today's Tasks" {plugin} />
	{#if reminderError}
		<p class="fulcrum-muted">Reminders unavailable: {reminderError}</p>
	{/if}
	{#if todayTasks.length === 0 && todayReminders.length === 0}
		<p class="fulcrum-muted">Nothing due or scheduled for today in tasks or reminders.</p>
	{:else}
		<ul class="fulcrum-task-list fulcrum-task-agenda-list fulcrum-task-agenda-list--compact fulcrum-task-agenda-list--halves">
			{#each todayTasks as t}
				<li>
					<TaskCard
						plugin={plugin}
						task={t}
						done={isDoneStatus(t.status, doneTask)}
						anchorLeaf={hoverParentLeaf}
						compact={true}
						enableDrag={true}
					/>
				</li>
			{/each}
			<li class="fulcrum-dash-reminders" use:reminderCards={{rows: todayReminders}}></li>
		</ul>
	{/if}
</section>

<section class="fulcrum-section" bind:this={pastDueTasksSection}>
	<TaskSectionHead title="Past Due Tasks" {plugin} />
	{#if pastDueTasks.length === 0 && pastDueReminders.length === 0}
		<p class="fulcrum-muted">No past-due tasks or reminders.</p>
	{:else}
		<ul class="fulcrum-task-list fulcrum-task-agenda-list fulcrum-task-agenda-list--compact fulcrum-task-agenda-list--halves">
			{#each pastDueTasks as t}
				<li>
					<TaskCard
						plugin={plugin}
						task={t}
						done={isDoneStatus(t.status, doneTask)}
						anchorLeaf={hoverParentLeaf}
						compact={true}
						enableDrag={true}
					/>
				</li>
			{/each}
			<li class="fulcrum-dash-reminders" use:reminderCards={{rows: pastDueReminders}}></li>
		</ul>
	{/if}
</section>

<section class="fulcrum-section fulcrum-section--gantt">
	<h2>Project timeline</h2>
	<div class="fulcrum-dashboard-gantt">
		<GanttMain
			{plugin}
			{hoverParentLeaf}
			variant="compact"
			embedded={true}
			includeTasks={false}
			onlyDatedItems={true}
			excludeOngoingProjects={true}
			requireBoundedProjectDates={true}
		/>
	</div>
</section>

