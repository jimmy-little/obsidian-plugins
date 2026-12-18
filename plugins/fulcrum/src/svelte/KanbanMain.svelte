<script lang="ts">
	import {convertReminderToTaskNote} from "../daybook/reminderToTaskNote";
	import type {WorkspaceLeaf} from "obsidian";
	import {Notice, Platform} from "obsidian";
	import {onDestroy, onMount} from "svelte";
	import type {RemindersBridge} from "../conduit/remindersBridge";
	import {readProjectListId} from "../conduit/mapping";
	import {formatTrackedMinutesShort} from "../fulcrum/utils/dates";
	import {reminderHasTime, reminderTrackedMs, runningReminderTimer} from "../daybook/reminderTimer";
	import {loadKanbanReminders, type KanbanReminders} from "../daybook/kanbanReminders";
	import {reminderCard} from "../daybook/reminderCard";
	import {applyReminderDropPlan, planReminderDrop, projectListIdFor} from "../fulcrum/kanban/reminderDrop";
	import type {FulcrumHost} from "../fulcrum/pluginBridge";
	import type {KanbanDimension, KanbanSwimlaneDimension} from "../fulcrum/settingsDefaults";
	import {isDoneStatus, isProjectDone, parseDoneStatusSet} from "../fulcrum/settingsDefaults";
	import {
		areaFilterState,
		indexRevision,
		reminderRevision,
		settingsRevision,
		timerRevision,
		viewProjectFilterPaths,
	} from "../fulcrum/stores";
	import {
		areaPathEnabled,
		buildAreaLifeModeMap,
		filterProjectsByAreaFocus,
		includeUnassignedProjectsForAreaKanban,
		resolveIndexedAreaLifeMode,
	} from "../fulcrum/utils/areaFocusFilter";
	import {projectMatchesViewProjectFilter} from "../fulcrum/utils/viewProjectFilter";
	import {collectHorizonTasks} from "../fulcrum/tasks/horizonTasks";
	import {buildProjectSidebarCounts} from "../fulcrum/utils/projectSidebarCounts";
	import {openReminderCounts, startOpenReminderCounts} from "../daybook/openReminderCounts";
	import {buildKanbanBoard, allColumnDefsForView} from "../fulcrum/kanban/buildBoard";
	import {applyKanbanDrop, applyKanbanSidebarDrop} from "../fulcrum/kanban/applyDrop";
	import {kanbanCellKey, kanbanProjectCardId, kanbanTaskCardId} from "../fulcrum/kanban/types";
	import type {KanbanCard, KanbanReminderCard} from "../fulcrum/kanban/types";
	import {
		FULCRUM_CALENDAR_TASK_MIME,
		findTaskByDragKey,
	} from "../fulcrum/calendar/calendarTaskSchedule";
	import {
		FULCRUM_SIDEBAR_PROJECT_MIME,
		findProjectByDragKey,
	} from "../fulcrum/sidebar/sidebarDrag";
	import {kanbanConfigKey, getKanbanHiddenColumns} from "../fulcrum/kanban/settingsKey";
	import {
		DATE_BUCKET_IDS,
		formatDateBucketHint,
		type DateBucketId,
	} from "../fulcrum/kanban/dateBuckets";
	import ProjectListRow from "./ProjectListRow.svelte";
	import TaskCard from "./TaskCard.svelte";
	import TaskToolbarActions from "./TaskToolbarActions.svelte";
	import TaskCreateToolbar from "./TaskCreateToolbar.svelte";
	import FulcrumViewToolbar from "./shared/FulcrumViewToolbar.svelte";

	export let plugin: FulcrumHost;
	export let hoverParentLeaf: WorkspaceLeaf | undefined = undefined;
	export let filterProjectPath: string | undefined = undefined;
	export let embedded = false;

	let showAddColumnMenu = false;
	let addColWrapEl: HTMLDivElement | undefined;

	let snapshot = plugin.vaultIndex.getSnapshot();
	$: rev = $indexRevision;
	$: {
		void rev;
		snapshot = plugin.vaultIndex.getSnapshot();
	}

	$: sRev = $settingsRevision;
	$: doneTask = (void sRev, parseDoneStatusSet(plugin.settings.taskDoneStatuses));
	$: projectCounts = buildProjectSidebarCounts(snapshot, doneTask, $openReminderCounts);
	$: areaFilter = $areaFilterState;
	$: selectedProjectPaths = $viewProjectFilterPaths;
	$: lifeModeMap = buildAreaLifeModeMap(snapshot.areas, {
		projects: snapshot.projects,
		app: plugin.app,
		typeField: plugin.settings.typeField,
		areaTypeValue: plugin.settings.areaTypeValue,
		settings: plugin.settings,
	});
	$: kanbanView = (void sRev, plugin.settings.kanbanView);
	$: effectiveKanbanView = filterProjectPath ? "tasks" : kanbanView;
	$: columnBy = (void sRev,
		filterProjectPath && plugin.settings.kanbanColumnBy === "project"
			? "status"
			: plugin.settings.kanbanColumnBy);
	$: swimlaneBy = (void sRev,
		filterProjectPath && plugin.settings.kanbanSwimlaneBy === "project"
			? "none"
			: plugin.settings.kanbanSwimlaneBy);
	$: projectCandidates = (void sRev, snapshot.projects
		.filter((p) => !isProjectDone(p, plugin.settings))
		.filter((p) => !filterProjectPath || p.file.path === filterProjectPath)
		.filter((p) => projectMatchesViewProjectFilter(p, selectedProjectPaths)));
	$: activeProjects = includeUnassignedProjectsForAreaKanban(
		filterProjectsByAreaFocus(projectCandidates, areaFilter, lifeModeMap),
		(columnBy === "area" || swimlaneBy === "area") ? projectCandidates : [],
	);
	$: openTasks = collectHorizonTasks(
		snapshot,
		plugin.settings,
		areaFilter,
		lifeModeMap,
		doneTask,
		selectedProjectPaths,
	).filter((t) => !filterProjectPath || t.projectFile?.path === filterProjectPath);

	$: kanbanSnapshot = {
		...snapshot,
		areas: snapshot.areas.filter((a) => {
			const lm = resolveIndexedAreaLifeMode(a, plugin.settings);
			return areaPathEnabled(a.file.path, lm, areaFilter);
		}),
	};

	$: kanbanBuildSettings = (void sRev, filterProjectPath
		? {...plugin.settings, kanbanView: "tasks" as const, kanbanColumnBy: columnBy, kanbanSwimlaneBy: swimlaneBy}
		: plugin.settings);
	$: projectDateSource = (void sRev, plugin.settings.kanbanProjectDateSource);

	// Apple Reminders of the projects' linked lists (task boards only), from Daybook's mirror.
	let kanbanReminders: KanbanReminders | null = null;
	let reminderBridge: RemindersBridge | null = null;
	let reminderLoadId = 0;
	let reminderRetry: number | undefined;
	let reminderPoll: number | undefined;
	// A project's own board takes the project straight from the index (as its Tasks tab does), not
	// through the global area / project filters, which belong to the main Kanban view.
	$: embeddedProject = filterProjectPath
		? (void rev, plugin.vaultIndex.resolveProjectByPath(filterProjectPath) ?? null)
		: null;
	$: reminderProjects = filterProjectPath
		? embeddedProject ? [embeddedProject] : []
		: effectiveKanbanView === "tasks" ? activeProjects : [];
	$: reminderKey = (void sRev, reminderProjects
		.map((p) => `${p.file.path}=${readProjectListId(plugin.app, p, plugin.settings) ?? ""}`)
		.join("|"));
	// Reload when the projects or their lists change, and after a reminder changes anywhere in Fulcrum.
	$: void reloadReminders(reminderKey, $reminderRevision);

	async function reloadReminders(_key?: string, _rev?: number): Promise<void> {
		const id = ++reminderLoadId;
		window.clearTimeout(reminderRetry);
		try {
			const loaded = reminderProjects.length > 0 ? await loadKanbanReminders(plugin, reminderProjects) : null;
			if (id === reminderLoadId) kanbanReminders = loaded;
		} catch (e) {
			console.warn("Fulcrum: couldn't load reminders for the board", e);
			// Keep what's shown and try again shortly: a busy or restarting server shouldn't leave the
			// board without reminders until it's reopened.
			if (id === reminderLoadId) reminderRetry = window.setTimeout(() => void reloadReminders(), 15_000);
		}
	}

	onMount(() => startOpenReminderCounts(plugin));

	onMount(() => {
		if (Platform.isDesktopApp && plugin.settings.conduitEnabled) {
			void plugin.getRemindersBridge().then((b) => (reminderBridge = b)).catch(() => undefined);
		}
		// Pick up changes made in Reminders itself (the mirror syncs on its own), like Today does.
		const sec = plugin.settings.remindersQueryRefreshSeconds > 0 ? plugin.settings.remindersQueryRefreshSeconds : 300;
		reminderPoll = window.setInterval(() => void reloadReminders(), sec * 1000);
	});

	onDestroy(() => {
		window.clearInterval(reminderPoll);
		window.clearTimeout(reminderRetry);
		reminderLoadId++; // a load still in flight lands nowhere
	});

	/** Draws a reminder with the shared task-card renderer (daybook/reminderCard.ts). */
	function reminderCardEl(node: HTMLElement, card: KanbanReminderCard) {
		const render = (c: KanbanReminderCard) => {
			node.empty();
			node.appendChild(
				reminderCard(c.reminder, 0, c.subtaskCount, {
					app: plugin.app,
					host: plugin,
					bridge: reminderBridge,
					projects: new Map(c.project ? [[c.reminder.list_uuid, c.project]] : []),
					showProject: !filterProjectPath,
					openProject: (p) => void plugin.openProjectSummary(p.file.path),
					onChanged: () => reloadReminders(),
					timer: plugin.timer?.control ?? null,
					started: reminderStarted(c),
					onConvert: (r, p) => convertReminderToTaskNote(plugin, r, p, reminderBridge).then(() => reloadReminders()),
				}),
			);
		};
		render(card);
		return {update: render};
	}

	/** A reminder dropped on another cell: its section, list or due date changes in Reminders. */
	async function dropReminder(
		card: KanbanReminderCard,
		fromLane: string,
		fromCol: string,
		toLane: string,
		toCol: string,
	): Promise<void> {
		const bridge = reminderBridge;
		if (!bridge) return;
		const steps: {dimension: KanbanDimension; id: string; label: string}[] = [];
		if (swimlaneBy !== "none" && fromLane !== toLane) {
			steps.push({dimension: swimlaneBy, id: toLane, label: board.lanes.find((l) => l.id === toLane)?.label ?? toLane});
		}
		if (fromCol !== toCol) {
			steps.push({dimension: columnBy, id: toCol, label: board.columns.find((c) => c.id === toCol)?.label ?? toCol});
		}
		const busy = new Notice("Updating Reminders…", 0);
		try {
			for (const step of steps) {
				const toProject = step.dimension === "project" ? activeProjects.find((p) => p.file.path === step.id) ?? null : null;
				const plan = planReminderDrop({
					card,
					dimension: step.dimension,
					toColumnId: step.id,
					toColumnLabel: step.label,
					settings: kanbanBuildSettings,
					list: kanbanReminders?.lists.get(card.reminder.list_uuid) ?? null,
					toProject,
					toProjectListId: projectListIdFor(plugin.app, plugin.settings, toProject),
				});
				if (plan.kind === "refuse") {
					new Notice(plan.message);
					return;
				}
				await applyReminderDropPlan(bridge, card.reminder.uuid, plan);
			}
		} catch (e) {
			console.error(e);
			const msg = e instanceof Error ? e.message : String(e);
			new Notice(msg.length < 160 ? msg : "Could not update the reminder.");
		} finally {
			busy.hide();
			await reloadReminders();
		}
	}

	function reminderStarted(c: KanbanReminderCard): {elapsed: () => string; live: boolean} | null {
		if (!c.running || !plugin.timer) return null;
		const path = c.project?.file.path ?? null;
		const live = !!runningReminderTimer(plugin.timer, c.reminder, path);
		return {
			live,
			elapsed: () => {
				const ms = reminderTrackedMs(plugin.timer, c.reminder, path);
				return live
					? plugin.timer.formatTimeForTimerDisplay(ms)
					: formatTrackedMinutesShort(Math.round(ms / 60000));
			},
		};
	}

	/** Marks the cards whose reminder has a timer running, so they sit in the in-progress column. */
	function reminderCardsWithTimers(cards: KanbanReminderCard[], _rev: number): KanbanReminderCard[] {
		return cards.map((c) => {
			const path = c.project?.file.path ?? null;
			const running = !!runningReminderTimer(plugin.timer, c.reminder, path) || reminderHasTime(plugin.timer, c.reminder, path);
			return running === !!c.running ? c : {...c, running};
		});
	}

	$: board = buildKanbanBoard(
		plugin.app,
		kanbanBuildSettings,
		kanbanSnapshot,
		activeProjects,
		openTasks,
		effectiveKanbanView === "tasks" ? reminderCardsWithTimers(kanbanReminders?.cards ?? [], $timerRevision) : [],
	);

	$: allColumnsForMenu = allColumnDefsForView(
		plugin.app,
		kanbanBuildSettings,
		kanbanSnapshot,
		activeProjects,
		openTasks,
		columnBy,
	);

	$: hiddenSet = new Set(getKanbanHiddenColumns(kanbanBuildSettings, effectiveKanbanView, columnBy));
	$: hiddenColumns = allColumnsForMenu.filter((c) => hiddenSet.has(c.id));

	const DIMENSION_OPTIONS: {id: KanbanDimension; label: string}[] = [
		{id: "area", label: "Area"},
		{id: "project", label: "Project"},
		{id: "status", label: "Status"},
		{id: "date", label: "Date"},
	];

	const SWIMLANE_OPTIONS: {id: KanbanSwimlaneDimension; label: string}[] = [
		{id: "none", label: "None"},
		{id: "area", label: "Area"},
		{id: "project", label: "Project"},
		{id: "status", label: "Status"},
		{id: "date", label: "Date"},
	];

	function dimensionDisabled(d: KanbanDimension, forSwimlane: boolean): boolean {
		if (forSwimlane) return d === columnBy;
		return swimlaneBy !== "none" && d === swimlaneBy;
	}

	function isDateBucketId(id: string): id is DateBucketId {
		return (DATE_BUCKET_IDS as readonly string[]).includes(id);
	}

	function dateBucketHint(id: string): string | null {
		if (!isDateBucketId(id)) return null;
		return formatDateBucketHint(id, plugin.settings.calendarFirstDayOfWeek);
	}

	$: columnDimensionOptions = DIMENSION_OPTIONS.filter(
		(opt) => effectiveKanbanView === "tasks" || opt.id !== "project",
	);
	$: swimlaneDimensionOptions = SWIMLANE_OPTIONS.filter(
		(opt) => opt.id === "none" || effectiveKanbanView === "tasks" || opt.id !== "project",
	);

	async function setKanbanView(v: "projects" | "tasks"): Promise<void> {
		await plugin.patchSettings({kanbanView: v});
	}

	async function setColumnBy(v: KanbanDimension): Promise<void> {
		const patch: Partial<typeof plugin.settings> = {kanbanColumnBy: v};
		if (swimlaneBy === v) patch.kanbanSwimlaneBy = "none";
		await plugin.patchSettings(patch);
	}

	async function setSwimlaneBy(v: KanbanSwimlaneDimension): Promise<void> {
		const patch: Partial<typeof plugin.settings> = {kanbanSwimlaneBy: v};
		if (v !== "none" && v === columnBy) patch.kanbanColumnBy = "area";
		await plugin.patchSettings(patch);
	}

	async function setProjectDateSource(v: "nextReview" | "deadline"): Promise<void> {
		await plugin.patchSettings({kanbanProjectDateSource: v});
	}

	function onColumnByChange(ev: Event): void {
		void setColumnBy((ev.currentTarget as HTMLSelectElement).value as KanbanDimension);
	}

	function onSwimlaneByChange(ev: Event): void {
		void setSwimlaneBy((ev.currentTarget as HTMLSelectElement).value as KanbanSwimlaneDimension);
	}

	async function hideColumn(id: string): Promise<void> {
		const key = kanbanConfigKey(effectiveKanbanView, columnBy);
		const hidden = {...plugin.settings.kanbanHiddenColumns};
		const list = [...(hidden[key] ?? []), id];
		hidden[key] = list;
		const order = {...plugin.settings.kanbanColumnOrder};
		order[key] = (order[key] ?? []).filter((x) => x !== id);
		await plugin.patchSettings({kanbanHiddenColumns: hidden, kanbanColumnOrder: order});
	}

	async function unhideColumn(id: string): Promise<void> {
		showAddColumnMenu = false;
		const key = kanbanConfigKey(effectiveKanbanView, columnBy);
		const hidden = {...plugin.settings.kanbanHiddenColumns};
		hidden[key] = (hidden[key] ?? []).filter((x) => x !== id);
		const order = {...plugin.settings.kanbanColumnOrder};
		order[key] = [...(order[key] ?? []), id];
		await plugin.patchSettings({kanbanHiddenColumns: hidden, kanbanColumnOrder: order});
	}

	async function reorderColumns(fromId: string, toId: string): Promise<void> {
		const visible = board.columns.map((c) => c.id);
		const fromIdx = visible.indexOf(fromId);
		const toIdx = visible.indexOf(toId);
		if (fromIdx < 0 || toIdx < 0 || fromIdx === toIdx) return;
		const next = [...visible];
		next.splice(fromIdx, 1);
		next.splice(toIdx, 0, fromId);
		const key = kanbanConfigKey(effectiveKanbanView, columnBy);
		const order = {...plugin.settings.kanbanColumnOrder, [key]: next};
		await plugin.patchSettings({kanbanColumnOrder: order});
	}

	let draggedColumnId: string | null = null;
	let draggedCard: {card: KanbanCard; laneId: string; columnId: string} | null = null;
	let dragOverCell: string | null = null;

	function onColumnDragStart(ev: DragEvent, id: string): void {
		const t = ev.target as HTMLElement;
		if (t.closest("button.fulcrum-kanban__column-hide, button.fulcrum-linklike")) return;
		draggedColumnId = id;
		ev.dataTransfer?.setData("text/plain", id);
		if (ev.dataTransfer) ev.dataTransfer.effectAllowed = "move";
		(ev.currentTarget as HTMLElement)?.classList.add("fulcrum-kanban__column-head--dragging");
	}

	function onColumnDragEnd(ev: DragEvent): void {
		draggedColumnId = null;
		(ev.currentTarget as HTMLElement)?.classList.remove("fulcrum-kanban__column-head--dragging");
	}

	function onColumnDragOver(ev: DragEvent, toId: string): void {
		ev.preventDefault();
		if (!draggedColumnId || draggedColumnId === toId) return;
		if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
	}

	function onColumnDrop(ev: DragEvent, toId: string): void {
		ev.preventDefault();
		if (!draggedColumnId || draggedColumnId === toId) return;
		void reorderColumns(draggedColumnId, toId);
	}

	function onCardDragStart(
		ev: DragEvent,
		card: KanbanCard,
		laneId: string,
		columnId: string,
	): void {
		if (card.kind === "reminder" && !reminderBridge) {
			ev.preventDefault();
			new Notice("Reminders can only be moved on the Mac running Fulcrum Bridge (turn it on under Apple Reminders).");
			return;
		}
		draggedCard = {card, laneId, columnId};
		ev.dataTransfer?.setData("application/x-fulcrum-kanban-card", card.id);
		if (ev.dataTransfer) ev.dataTransfer.effectAllowed = "move";
	}

	function onCardDragEnd(): void {
		draggedCard = null;
		dragOverCell = null;
	}

	function sidebarDropTypes(types: readonly string[]): boolean {
		return (
			types.includes(FULCRUM_CALENDAR_TASK_MIME) ||
			types.includes(FULCRUM_SIDEBAR_PROJECT_MIME)
		);
	}

	function onCellDragOver(ev: DragEvent, laneId: string, columnId: string): void {
		const types = ev.dataTransfer?.types ?? [];
		if (!draggedCard && !sidebarDropTypes(types)) return;
		ev.preventDefault();
		if (ev.dataTransfer) ev.dataTransfer.dropEffect = "move";
		dragOverCell = kanbanCellKey(laneId, columnId);
	}

	function onCellDragLeave(laneId: string, columnId: string): void {
		const key = kanbanCellKey(laneId, columnId);
		if (dragOverCell === key) dragOverCell = null;
	}

	function cardFromSidebarDrop(ev: DragEvent): KanbanCard | null {
		const types = ev.dataTransfer?.types ?? [];
		if (types.includes(FULCRUM_CALENDAR_TASK_MIME)) {
			if (effectiveKanbanView !== "tasks") return null;
			const key = ev.dataTransfer?.getData(FULCRUM_CALENDAR_TASK_MIME);
			if (!key) return null;
			const task = findTaskByDragKey(snapshot.tasks, key);
			if (!task || isDoneStatus(task.status, doneTask)) return null;
			return {
				kind: "task",
				id: kanbanTaskCardId(task),
				task,
				done: false,
			};
		}
		if (types.includes(FULCRUM_SIDEBAR_PROJECT_MIME)) {
			if (effectiveKanbanView !== "projects") return null;
			const key = ev.dataTransfer?.getData(FULCRUM_SIDEBAR_PROJECT_MIME);
			if (!key) return null;
			const project = findProjectByDragKey(activeProjects, key);
			if (!project) return null;
			return {kind: "project", id: kanbanProjectCardId(project), project};
		}
		return null;
	}

	async function onCellDrop(ev: DragEvent, laneId: string, columnId: string): Promise<void> {
		ev.preventDefault();
		dragOverCell = null;
		const sidebarCard = cardFromSidebarDrop(ev);
		if (sidebarCard) {
			try {
				await applyKanbanSidebarDrop(
					plugin,
					plugin.settings,
					snapshot,
					sidebarCard,
					laneId,
					columnId,
				);
			} catch {
				/* notice in applyKanbanSidebarDrop */
			}
			return;
		}
		if (!draggedCard) return;
		const {card, laneId: fromLane, columnId: fromCol} = draggedCard;
		draggedCard = null;
		if (fromLane === laneId && fromCol === columnId && swimlaneBy === "none") return;
		if (card.kind === "reminder") {
			await dropReminder(card, fromLane, fromCol, laneId, columnId);
			return;
		}
		try {
			await applyKanbanDrop(
				plugin,
				plugin.settings,
				snapshot,
				card,
				fromLane,
				fromCol,
				laneId,
				columnId,
			);
		} catch {
			/* notice shown in applyKanbanDrop */
		}
	}

	function handleClickOutside(ev: MouseEvent): void {
		if (!showAddColumnMenu) return;
		const t = ev.target as Node;
		if (addColWrapEl?.contains(t)) return;
		showAddColumnMenu = false;
	}

	function openProject(path: string): void {
		void plugin.openProjectSummary(path);
	}

	function openAreaFile(path: string): void {
		plugin.openLinkedNoteFromFulcrum(path, hoverParentLeaf);
	}

	$: showProjectDateToggle =
		effectiveKanbanView === "projects" &&
		(columnBy === "date" || swimlaneBy === "date");
	$: showDateHintsForColumns = columnBy === "date";
	$: showDateHintsForLanes = swimlaneBy === "date";
	$: hasSwimlanes = swimlaneBy !== "none";
	$: showAddColumn = !hasSwimlanes;

	let collapsedLaneIds = new Set<string>();
	let colHeadHeight = 0;

	function laneCardCount(laneId: string): number {
		let total = 0;
		for (const col of board.columns) {
			total += board.cells.get(kanbanCellKey(laneId, col.id))?.length ?? 0;
		}
		return total;
	}

	function toggleLaneCollapsed(laneId: string): void {
		const next = new Set(collapsedLaneIds);
		if (next.has(laneId)) next.delete(laneId);
		else next.add(laneId);
		collapsedLaneIds = next;
	}

	function laneCollapsed(laneId: string): boolean {
		return collapsedLaneIds.has(laneId);
	}
</script>

<svelte:window on:click={handleClickOutside} />

<div class="fulcrum-kanban" data-fulcrum-kanban-root>
	{#if !embedded}
	<FulcrumViewToolbar ariaLabel="Kanban toolbar" className="fulcrum-kanban__toolbar">
		<svelte:fragment slot="primary">
		<div
			class="fulcrum-kanban__view-toggle fulcrum-kanban__view-toggle--mode"
			role="tablist"
			aria-label="Kanban view"
		>
			<button
				type="button"
				role="tab"
				class="fulcrum-kanban__view-btn"
				class:fulcrum-kanban__view-btn--active={kanbanView === "projects"}
				aria-selected={kanbanView === "projects"}
				on:click={() => void setKanbanView("projects")}
			>
				Projects
			</button>
			<button
				type="button"
				role="tab"
				class="fulcrum-kanban__view-btn"
				class:fulcrum-kanban__view-btn--active={kanbanView === "tasks"}
				aria-selected={kanbanView === "tasks"}
				on:click={() => void setKanbanView("tasks")}
			>
				Tasks
			</button>
		</div>

		<label class="fulcrum-kanban__toolbar-label" for="fulcrum-kanban-column-by">
			<span>Columns by</span>
			<select
				id="fulcrum-kanban-column-by"
				class="dropdown fulcrum-kanban__column-select"
				value={columnBy}
				on:change={onColumnByChange}
			>
				{#each columnDimensionOptions as opt}
					<option value={opt.id} disabled={dimensionDisabled(opt.id, false) || undefined}>
						{opt.label}
					</option>
				{/each}
			</select>
		</label>

		<label class="fulcrum-kanban__toolbar-label" for="fulcrum-kanban-swimlane-by">
			<span>Swimlanes by</span>
			<select
				id="fulcrum-kanban-swimlane-by"
				class="dropdown fulcrum-kanban__column-select"
				value={swimlaneBy}
				on:change={onSwimlaneByChange}
			>
				{#each swimlaneDimensionOptions as opt}
					<option
						value={opt.id}
						disabled={(opt.id !== "none" && dimensionDisabled(opt.id, true)) || undefined}
					>
						{opt.label}
					</option>
				{/each}
			</select>
		</label>

		{#if showProjectDateToggle}
			<div class="fulcrum-kanban__view-toggle" role="group" aria-label="Project date field">
				<button
					type="button"
					class="fulcrum-kanban__view-btn"
					class:fulcrum-kanban__view-btn--active={projectDateSource === "nextReview"}
					on:click={() => void setProjectDateSource("nextReview")}
				>
					Next review
				</button>
				<button
					type="button"
					class="fulcrum-kanban__view-btn"
					class:fulcrum-kanban__view-btn--active={projectDateSource === "deadline"}
					on:click={() => void setProjectDateSource("deadline")}
				>
					Deadline
				</button>
			</div>
		{/if}
		</svelte:fragment>
		<svelte:fragment slot="actions">
			<TaskToolbarActions {plugin} />
		</svelte:fragment>
	</FulcrumViewToolbar>
	{/if}

	{#if embedded && filterProjectPath}
		<div class="fulcrum-kanban__embedded-actions">
			<TaskCreateToolbar {plugin} projectPath={filterProjectPath} />
		</div>
	{/if}

	<div
		class="fulcrum-kanban__viewport"
		style={hasSwimlanes && colHeadHeight ? `--kanban-sticky-head: ${colHeadHeight}px` : undefined}
	>
		<div
			class="fulcrum-kanban__grid"
			class:fulcrum-kanban__grid--with-add={showAddColumn}
			style={`--kanban-col-count: ${board.columns.length}`}
		>
			<div
				class="fulcrum-kanban__col-headers"
				bind:clientHeight={colHeadHeight}
			>
				{#each board.columns as col (col.id)}
					{@const cards = board.cells.get(kanbanCellKey("__all__", col.id)) ?? []}
					<div
						class="fulcrum-kanban__column-head"
						data-column-id={col.id}
						draggable="true"
						role="button"
						tabindex="0"
						aria-label="Drag to reorder column"
						on:dragstart={(e) => onColumnDragStart(e, col.id)}
						on:dragend={onColumnDragEnd}
						on:dragover={(e) => onColumnDragOver(e, col.id)}
						on:drop={(e) => onColumnDrop(e, col.id)}
					>
						{#if col.area}
							<button
								type="button"
								class="fulcrum-linklike fulcrum-kanban__column-title"
								on:click|stopPropagation={() => openAreaFile(col.area.file.path)}
							>
								<span class="fulcrum-area-icon">{col.area.icon ?? "▸"}</span>
								<span>{col.label}</span>
							</button>
						{:else}
							<div class="fulcrum-kanban__column-title-wrap">
								<span class="fulcrum-kanban__column-title">{col.label}</span>
								{#if showDateHintsForColumns}
									{@const colHint = dateBucketHint(col.id)}
									{#if colHint}
										<span class="fulcrum-kanban__date-hint">{colHint}</span>
									{/if}
								{/if}
							</div>
						{/if}
						<div class="fulcrum-kanban__column-head-right">
							{#if !hasSwimlanes}
								<span class="fulcrum-kanban__column-count">{cards.length}</span>
							{/if}
							<button
								type="button"
								class="fulcrum-kanban__column-hide clickable-icon"
								aria-label="Hide column"
								title="Hide column"
								on:click|stopPropagation={() => void hideColumn(col.id)}
							>
								<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24"/><line x1="1" y1="1" x2="23" y2="23"/></svg>
							</button>
						</div>
					</div>
				{/each}

				{#if showAddColumn}
					<div class="fulcrum-kanban__add-col-wrap" bind:this={addColWrapEl}>
						<button
							type="button"
							class="fulcrum-kanban__add-col-btn clickable-icon"
							aria-label="Add or unhide column"
							title="Add column"
							aria-expanded={showAddColumnMenu}
							aria-haspopup="true"
							on:click|stopPropagation={() => (showAddColumnMenu = !showAddColumnMenu)}
						>
							<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="16"/><line x1="8" y1="12" x2="16" y2="12"/></svg>
						</button>
						{#if showAddColumnMenu}
							<div class="fulcrum-kanban__add-col-menu" role="menu">
								{#if hiddenColumns.length === 0}
									<p class="fulcrum-kanban__add-col-empty">No hidden columns. Hide a column to add it back here.</p>
								{:else}
									{#each hiddenColumns as h}
										<button
											type="button"
											class="fulcrum-kanban__add-col-item"
											role="menuitem"
											on:click={() => void unhideColumn(h.id)}
										>
											{h.label}
										</button>
									{/each}
								{/if}
							</div>
						{/if}
					</div>
				{/if}
			</div>

			{#each board.lanes as lane (lane.id)}
				{#if hasSwimlanes}
					<div class="fulcrum-kanban__lane-header">
						<button
							type="button"
							class="fulcrum-kanban__lane-toggle clickable-icon"
							aria-expanded={!laneCollapsed(lane.id)}
							aria-label={laneCollapsed(lane.id) ? "Expand swimlane" : "Collapse swimlane"}
							title={laneCollapsed(lane.id) ? "Expand" : "Collapse"}
							on:click={() => toggleLaneCollapsed(lane.id)}
						>
							<svg
								class="fulcrum-kanban__lane-chevron"
								class:fulcrum-kanban__lane-chevron--collapsed={laneCollapsed(lane.id)}
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								stroke-width="2"
								stroke-linecap="round"
								stroke-linejoin="round"
								aria-hidden="true"
							>
								<polyline points="6 9 12 15 18 9" />
							</svg>
						</button>
						<div class="fulcrum-kanban__lane-header-main">
							{#if lane.area}
								<button
									type="button"
									class="fulcrum-linklike fulcrum-kanban__lane-title"
									on:click={() => openAreaFile(lane.area.file.path)}
								>
									<span class="fulcrum-area-icon">{lane.area.icon ?? "▸"}</span>
									{lane.label}
								</button>
							{:else}
								<div class="fulcrum-kanban__column-title-wrap">
									<span class="fulcrum-kanban__lane-title">{lane.label}</span>
									{#if showDateHintsForLanes}
										{@const laneHint = dateBucketHint(lane.id)}
										{#if laneHint}
											<span class="fulcrum-kanban__date-hint">{laneHint}</span>
										{/if}
									{/if}
								</div>
							{/if}
						</div>
						<span class="fulcrum-kanban__lane-count">
							{laneCardCount(lane.id)} {laneCardCount(lane.id) === 1 ? "issue" : "issues"}
						</span>
					</div>
				{/if}

				{#if !hasSwimlanes || !laneCollapsed(lane.id)}
					<div class="fulcrum-kanban__lane-row">
						{#each board.columns as col (col.id)}
							{@const cellKey = kanbanCellKey(lane.id, col.id)}
							{@const cards = board.cells.get(cellKey) ?? []}
							<div
								class="fulcrum-kanban__cell"
								class:fulcrum-kanban__cell--drag-over={dragOverCell === cellKey}
								data-column-id={col.id}
								role="region"
								aria-label="{col.label} cards"
								on:dragover={(e) => onCellDragOver(e, lane.id, col.id)}
								on:dragleave={() => onCellDragLeave(lane.id, col.id)}
								on:drop={(e) => void onCellDrop(e, lane.id, col.id)}
							>
								{#if hasSwimlanes}
									<span class="fulcrum-kanban__cell-count">{cards.length}</span>
								{/if}
								{#each cards as card (card.id)}
									<div class="fulcrum-kanban__card-wrap fulcrum-task-drag-row">
										<span
											class="fulcrum-task-drag-row__grip"
											aria-hidden="true"
											draggable="true"
											role="button"
											tabindex="0"
											aria-label="Drag card"
											title="Drag to move"
											on:dragstart={(e) => onCardDragStart(e, card, lane.id, col.id)}
											on:dragend={onCardDragEnd}
										>⋮⋮</span>
										<div class="fulcrum-kanban__card-cell fulcrum-task-drag-row__card">
											{#if card.kind === "project"}
												<ProjectListRow
													{plugin}
													{hoverParentLeaf}
													p={card.project}
													tile={true}
													selectedPath={null}
													onSelectProject={openProject}
													openTaskCount={projectCounts.get(card.project.file.path)?.openTasks ?? 0}
													upcomingMeetingCount={projectCounts.get(card.project.file.path)?.upcomingMeetings ?? 0}
												/>
											{:else if card.kind === "reminder"}
												<div class="fulcrum-kanban__reminder" use:reminderCardEl={card}></div>
											{:else}
												<TaskCard
													{plugin}
													task={card.task}
													done={card.done}
													anchorLeaf={hoverParentLeaf}
												/>
											{/if}
										</div>
									</div>
								{/each}
							</div>
						{/each}
					</div>
				{/if}
			{/each}
		</div>
	</div>
</div>
