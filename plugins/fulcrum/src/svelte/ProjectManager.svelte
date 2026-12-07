<script lang="ts">
	import type {WorkspaceLeaf} from "obsidian";
	import {Platform, setIcon} from "obsidian";
	import type {FulcrumHost} from "../fulcrum/pluginBridge";
	import DashboardMain from "./DashboardMain.svelte";
	import TodayMain from "./TodayMain.svelte";
	import KanbanMain from "./KanbanMain.svelte";
	import CalendarMain from "./CalendarMain.svelte";
	import TimeMain from "./TimeMain.svelte";
	import WeeklyReviewMain from "./WeeklyReviewMain.svelte";
	import TasksMain from "./TasksMain.svelte";
	import TasksMonthHeatmap from "./TasksMonthHeatmap.svelte";
	import ProjectListPanel from "./ProjectListPanel.svelte";
	import TaskListPanel from "./TaskListPanel.svelte";
	import {settingsRevision, indexRevision} from "../fulcrum/stores";
	import {formatFriendlyLongDate} from "../fulcrum/utils/dates";
	import ProjectSummary from "./ProjectSummary.svelte";
	import AreaFilterPanel from "./AreaFilterPanel.svelte";
	import FulcrumLeafToolbar from "./FulcrumLeafToolbar.svelte";
	import DashboardWeatherBadge from "./DashboardWeatherBadge.svelte";
	import PeopleListPanel from "../orbit/svelte/PeopleListPanel.svelte";
	import PersonProfile from "../orbit/svelte/PersonProfile.svelte";
	import type {OrbitHost} from "../orbit/orbit/pluginHost";

	export let plugin: FulcrumHost;
	export let orbitHost: OrbitHost;
	export let hoverParentLeaf: WorkspaceLeaf;
	export let mainMode: "dashboard" | "today" | "review" | "tasks" | "project" | "kanban" | "calendar" | "time" | "orbit";
	export let projectPath: string | null;
	export let personPath: string | null = null;
	export let onSelectHome: () => void;
	export let onSelectTasks: () => void;
	export let onSelectProject: (path: string) => void;
	export let onSelectKanban: () => void;
	export let onSelectCalendar: () => void;
	export let onSelectTime: () => void;
	export let onSelectWeeklyReview: () => void;
	export let onSelectOrbit: () => void;
	export let onSelectPerson: (path: string) => void;
	/** When set (project mode in Project Manager), project summary shows a back control. */
	export let onBackFromProject: (() => void) | undefined = undefined;
	export let projectBackTargetLabel = "";

	const PM_LEFT_WIDTH_LS = "fulcrum-pm-left-col-px";
	const PM_LEFT_MIN = 200;
	const PM_MAIN_MIN = 280;
	const PM_SPLIT_PX = 5;

	function readStoredLeftWidth(): number | null {
		if (typeof localStorage === "undefined") return null;
		try {
			const s = localStorage.getItem(PM_LEFT_WIDTH_LS);
			if (!s) return null;
			const n = Number.parseInt(s, 10);
			if (!Number.isFinite(n) || n < PM_LEFT_MIN) return null;
			return n;
		} catch {
			return null;
		}
	}

	// The dashboard wants the width: its project-list sidebar starts collapsed and goes back to how you had it
	// when you leave. (Shell modes swap via $set, so this has to react to mainMode, not just run at mount.)
	let leftCollapsed = mainMode === "dashboard";
	let collapsedBeforeDashboard: boolean | null = mainMode === "dashboard" ? false : null;
	let previousMainMode = mainMode;

	function onMainModeChange(from: typeof mainMode, to: typeof mainMode): void {
		if (to === "dashboard" && from !== "dashboard") {
			collapsedBeforeDashboard = leftCollapsed;
			leftCollapsed = true;
		} else if (from === "dashboard" && to !== "dashboard" && collapsedBeforeDashboard !== null) {
			leftCollapsed = collapsedBeforeDashboard;
			collapsedBeforeDashboard = null;
		}
	}

	$: if (mainMode !== previousMainMode) {
		onMainModeChange(previousMainMode, mainMode);
		previousMainMode = mainMode;
	}
	let pmEl: HTMLDivElement | null = null;
	let leftWidthPx: number | null = readStoredLeftWidth();
	let homeBtnEl: HTMLButtonElement | null = null;
	let tasksBtnEl: HTMLButtonElement | null = null;
	let kanbanBtnEl: HTMLButtonElement | null = null;
	let timeBtnEl: HTMLButtonElement | null = null;
	let reviewBtnEl: HTMLButtonElement | null = null;
	let orbitBtnEl: HTMLButtonElement | null = null;
	let orgChartBtnEl: HTMLButtonElement | null = null;
	let collapseBtnEl: HTMLButtonElement | null = null;

	$: if (collapseBtnEl) {
		setIcon(collapseBtnEl, leftCollapsed ? "panel-left" : "panel-left-close");
	}

	$: selectedProjectPath = mainMode === "project" ? projectPath : null;
	$: selectedPersonPath = mainMode === "orbit" ? personPath : null;
	$: sRev = $settingsRevision;
	$: landingPage = (void sRev, plugin.settings.landingPage === "dashboard" ? "dashboard" : "today");
	$: homeActive = mainMode === landingPage;
	$: homeLabel = landingPage === "dashboard" ? "Dashboard" : "Today";
	$: if (homeBtnEl && plugin) {
		setIcon(homeBtnEl, landingPage === "dashboard" ? "layout-dashboard" : "sun");
	}
	$: if (tasksBtnEl && plugin) {
		setIcon(tasksBtnEl, "list-checks");
	}
	$: if (kanbanBtnEl && plugin) {
		setIcon(kanbanBtnEl, "columns-3");
	}
	$: if (timeBtnEl && plugin) {
		setIcon(timeBtnEl, "clock");
	}
	$: if (reviewBtnEl && plugin) {
		setIcon(reviewBtnEl, "glasses");
	}
	$: if (orbitBtnEl && plugin) {
		setIcon(orbitBtnEl, "users");
	}
	$: if (orgChartBtnEl) {
		setIcon(orgChartBtnEl, "git-branch");
	}
	$: void $indexRevision;
	$: kanbanView = (void sRev, plugin.settings.kanbanView);
	$: sidebarShowsTaskList = mainMode === "calendar";
	$: sidebarShowsHorizonSidebar = mainMode === "tasks";
	$: sidebarShowsPeople = mainMode === "orbit";
	$: sidebarShowsProjectFilter = mainMode === "kanban" || mainMode === "time";
	$: sidebarProjectDraggable = mainMode === "kanban" && kanbanView === "projects";
	const dashboardFriendlyDate = formatFriendlyLongDate();

	function maxLeftColWidth(): number {
		if (!pmEl) return 720;
		const pmW = pmEl.getBoundingClientRect().width;
		return Math.max(PM_LEFT_MIN, pmW - PM_SPLIT_PX - PM_MAIN_MIN);
	}

	function clampLeftWidth(w: number): number {
		return Math.min(Math.max(Math.round(w), PM_LEFT_MIN), maxLeftColWidth());
	}

	function persistLeftWidth(w: number): void {
		try {
			localStorage.setItem(PM_LEFT_WIDTH_LS, String(w));
		} catch {
			/* private mode / quota */
		}
	}

	function onSplitPointerDown(ev: PointerEvent): void {
		if (leftCollapsed) return;
		const handle = ev.currentTarget as HTMLElement;
		ev.preventDefault();
		handle.setPointerCapture(ev.pointerId);
		const aside = pmEl?.querySelector(".fulcrum-pm__sidebar--left");
		const startW =
			aside instanceof HTMLElement ? aside.getBoundingClientRect().width : PM_LEFT_MIN;
		const startX = ev.clientX;

		function move(e: PointerEvent): void {
			leftWidthPx = clampLeftWidth(startW + (e.clientX - startX));
		}

		function up(e: PointerEvent): void {
			handle.releasePointerCapture(e.pointerId);
			window.removeEventListener("pointermove", move);
			window.removeEventListener("pointerup", up);
			window.removeEventListener("pointercancel", up);
			if (leftWidthPx != null) persistLeftWidth(leftWidthPx);
		}

		window.addEventListener("pointermove", move);
		window.addEventListener("pointerup", up);
		window.addEventListener("pointercancel", up);
	}

	function collapseLeftIfNarrow(): void {
		if (typeof window === "undefined") return;
		if (Platform.isMobile || window.matchMedia("(max-width: 768px)").matches) {
			leftCollapsed = true;
		}
	}

	function onPersonSelected(path: string): void {
		collapseLeftIfNarrow();
		onSelectPerson(path);
	}

	function openOrgChartForSelection(): void {
		if (!selectedPersonPath) return;
		void orbitHost.openOrgChartForAnchor(selectedPersonPath);
	}

	function onProjectSelected(path: string): void {
		collapseLeftIfNarrow();
		onSelectProject(path);
	}

	function onSplitKeydown(ev: KeyboardEvent): void {
		if (leftCollapsed) return;
		if (ev.key !== "ArrowLeft" && ev.key !== "ArrowRight") return;
		ev.preventDefault();
		const aside = pmEl?.querySelector(".fulcrum-pm__sidebar--left");
		const cur =
			leftWidthPx ??
			(aside instanceof HTMLElement ? aside.getBoundingClientRect().width : 352);
		const step = ev.shiftKey ? 24 : 8;
		const delta = ev.key === "ArrowRight" ? step : -step;
		const next = clampLeftWidth(cur + delta);
		leftWidthPx = next;
		persistLeftWidth(next);
	}
</script>

<div
	bind:this={pmEl}
	class="fulcrum-pm"
	class:fulcrum-pm-left-collapsed={leftCollapsed}
	style={!leftCollapsed && leftWidthPx != null
		? `--fulcrum-pm-left-w: ${leftWidthPx}px`
		: undefined}
>
	<aside class="fulcrum-pm__sidebar fulcrum-pm__sidebar--left">
		<div class="fulcrum-pm__left-stack">
			<div
				class="fulcrum-pm__glyph-bar"
				class:fulcrum-pm__glyph-bar--collapsed={leftCollapsed}
				role="toolbar"
				aria-label="Project sidebar"
			>
				<button
					type="button"
					class="fulcrum-pm__glyph-btn clickable-icon"
					bind:this={collapseBtnEl}
					aria-label={leftCollapsed ? "Expand project list" : "Collapse project list"}
					title={leftCollapsed ? "Expand" : "Collapse"}
					on:click={() => (leftCollapsed = !leftCollapsed)}
				></button>
				<button
					type="button"
					class="fulcrum-pm__glyph-btn clickable-icon"
					class:fulcrum-pm__glyph-btn--active={homeActive}
					aria-label={homeLabel}
					title={homeLabel}
					bind:this={homeBtnEl}
					on:click={onSelectHome}
				></button>
				<button
					type="button"
					class="fulcrum-pm__glyph-btn clickable-icon"
					class:fulcrum-pm__glyph-btn--active={mainMode === "tasks"}
					aria-label="Tasks"
					title="Tasks"
					bind:this={tasksBtnEl}
					on:click={onSelectTasks}
				></button>
				<span class="fulcrum-pm__glyph-spacer" aria-hidden="true"></span>
				<button
					type="button"
					class="fulcrum-pm__glyph-btn clickable-icon"
					class:fulcrum-pm__glyph-btn--active={mainMode === "kanban"}
					aria-label="Kanban"
					title="Kanban"
					bind:this={kanbanBtnEl}
					on:click={onSelectKanban}
				></button>
				<button
					type="button"
					class="fulcrum-pm__glyph-btn clickable-icon"
					class:fulcrum-pm__glyph-btn--active={mainMode === "calendar"}
					aria-label="Calendar"
					title="Calendar"
					on:click={onSelectCalendar}
				>
					<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2" ry="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
				</button>
				<button
					type="button"
					class="fulcrum-pm__glyph-btn clickable-icon"
					class:fulcrum-pm__glyph-btn--active={mainMode === "time"}
					aria-label="Time tracked"
					title="Time tracked"
					bind:this={timeBtnEl}
					on:click={onSelectTime}
				></button>
				<button
					type="button"
					class="fulcrum-pm__glyph-btn clickable-icon"
					class:fulcrum-pm__glyph-btn--active={mainMode === "review"}
					aria-label="Review"
					title="Review"
					bind:this={reviewBtnEl}
					on:click={onSelectWeeklyReview}
				></button>
				<button
					type="button"
					class="fulcrum-pm__glyph-btn clickable-icon"
					class:fulcrum-pm__glyph-btn--active={mainMode === "orbit"}
					aria-label="Orbit"
					title="Orbit"
					bind:this={orbitBtnEl}
					on:click={onSelectOrbit}
				></button>
				{#if mainMode === "orbit"}
					<span class="fulcrum-pm__glyph-spacer" aria-hidden="true"></span>
					<button
						type="button"
						class="fulcrum-pm__glyph-btn clickable-icon"
						aria-label="Org chart for selected person"
						title="Org chart"
						disabled={!selectedPersonPath}
						bind:this={orgChartBtnEl}
						on:click={openOrgChartForSelection}
					></button>
				{/if}
			</div>
			{#if !leftCollapsed}
				<div
					class="fulcrum-pm__left-scroll"
					class:fulcrum-pm__left-scroll--tasks-fill={mainMode === "tasks"}
				>
					{#if sidebarShowsPeople}
						<div class="fulcrum-pm__sidebar-panel">
							<PeopleListPanel
								plugin={orbitHost}
								selectedPath={selectedPersonPath}
								onSelectPerson={onPersonSelected}
							/>
						</div>
					{:else if sidebarShowsHorizonSidebar}
						<div class="fulcrum-pm__sidebar-panel">
							<div class="fulcrum-pm__horizon-sidebar">
								<TasksMonthHeatmap {plugin} />
								<TaskListPanel {plugin} {hoverParentLeaf} facetsOnly hideProjectFilter />
								<div class="fulcrum-pm__horizon-projects">
									<ProjectListPanel
										{plugin}
										{hoverParentLeaf}
										selectedPath={null}
										onSelectProject={onProjectSelected}
										projectFilterMode
										showFacets={false}
									/>
								</div>
							</div>
						</div>
					{:else if sidebarShowsTaskList}
						<div class="fulcrum-pm__sidebar-panel">
							<TaskListPanel
								{plugin}
								{hoverParentLeaf}
								scheduleDragContext={mainMode === "calendar"}
							/>
						</div>
					{:else}
						<div class="fulcrum-pm__sidebar-panel">
							<ProjectListPanel
								{plugin}
								{hoverParentLeaf}
								selectedPath={selectedProjectPath}
								onSelectProject={onProjectSelected}
								sidebarDraggable={sidebarProjectDraggable}
								projectFilterMode={sidebarShowsProjectFilter}
							/>
						</div>
					{/if}
				</div>
			{/if}
		</div>
	</aside>

	<button
		type="button"
		class="fulcrum-pm__split"
		disabled={leftCollapsed}
		aria-label="Resize project list. Drag or use arrow keys."
		on:pointerdown={onSplitPointerDown}
		on:keydown={onSplitKeydown}
	></button>

	<main
		class="fulcrum-pm__main fulcrum-view-root fulcrum-dashboard"
		class:fulcrum-pm__main--kanban-fill={mainMode === "kanban"}
		class:fulcrum-pm__main--project-fill={mainMode === "project" && !!projectPath}
		class:fulcrum-pm__main--tasks-fill={mainMode === "tasks"}
		class:fulcrum-pm__main--today-fill={mainMode === "today"}
	>
		{#if mainMode === "today"}
			<div class="fulcrum-pm__panel">
				<TodayMain {plugin} {hoverParentLeaf} />
			</div>
		{:else if mainMode === "dashboard"}
			<div class="fulcrum-pm__panel">
				<header class="fulcrum-pm__main-head">
					<h1 class="fulcrum-pm__main-title">{dashboardFriendlyDate}</h1>
					<div class="fulcrum-dashboard__actions">
						<DashboardWeatherBadge {plugin} />
						<FulcrumLeafToolbar {plugin} />
					</div>
				</header>
				<DashboardMain {plugin} hoverParentLeaf={hoverParentLeaf} />
			</div>
		{:else if mainMode === "review"}
			<div class="fulcrum-pm__panel">
				<header class="fulcrum-pm__main-head">
					<h1 class="fulcrum-pm__main-title">Review</h1>
					<FulcrumLeafToolbar {plugin} />
				</header>
				<WeeklyReviewMain {plugin} hoverParentLeaf={hoverParentLeaf} />
			</div>
		{:else if mainMode === "tasks"}
			<div class="fulcrum-pm__panel">
				<TasksMain {plugin} {hoverParentLeaf} />
			</div>
		{:else if mainMode === "kanban"}
			<div class="fulcrum-pm__panel">
				<header class="fulcrum-pm__main-head">
					<h1 class="fulcrum-pm__main-title">Kanban</h1>
					<FulcrumLeafToolbar {plugin} />
				</header>
				<KanbanMain {plugin} {hoverParentLeaf} />
			</div>
		{:else if mainMode === "calendar"}
			<div class="fulcrum-pm__panel">
				<header class="fulcrum-pm__main-head">
					<h1 class="fulcrum-pm__main-title">Calendar</h1>
					<FulcrumLeafToolbar {plugin} />
				</header>
				<CalendarMain {plugin} {hoverParentLeaf} />
			</div>
		{:else if mainMode === "time"}
			<div class="fulcrum-pm__panel">
				<header class="fulcrum-pm__main-head">
					<h1 class="fulcrum-pm__main-title">Time</h1>
					<FulcrumLeafToolbar {plugin} />
				</header>
				<TimeMain {plugin} {hoverParentLeaf} activeTab={plugin.settings.timeModeTab} />
			</div>
		{:else if mainMode === "orbit"}
			<div class="fulcrum-pm__panel">
				<header class="fulcrum-pm__main-head">
					<h1 class="fulcrum-pm__main-title">Orbit</h1>
					<FulcrumLeafToolbar {plugin} />
				</header>
				{#if personPath}
					{#key personPath}
						<PersonProfile plugin={orbitHost} filePath={personPath} />
					{/key}
				{:else}
					<p class="fulcrum-muted">Pick a person from the list.</p>
				{/if}
			</div>
		{:else if mainMode === "project"}
			<div class="fulcrum-pm__panel">
				{#if projectPath}
					{#key projectPath}
						<ProjectSummary
							{plugin}
							{projectPath}
							{hoverParentLeaf}
							onBackFromProject={onBackFromProject}
							backTargetLabel={projectBackTargetLabel}
						/>
					{/key}
				{:else}
					<p class="fulcrum-muted">Pick a project from the list.</p>
				{/if}
			</div>
		{/if}
	</main>

	<div class="fulcrum-pm__area-bar">
		<AreaFilterPanel {plugin} variant="bottom-bar" />
	</div>
</div>
