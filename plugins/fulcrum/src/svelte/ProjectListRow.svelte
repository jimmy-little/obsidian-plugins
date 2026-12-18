<script lang="ts">
	import type {WorkspaceLeaf} from "obsidian";
	import type {FulcrumHost} from "../fulcrum/pluginBridge";
	import {showFulcrumProjectCardContextMenu} from "../fulcrum/projectCardContextMenu";
	import type {IndexedProject} from "../fulcrum/types";
	import {daysUntilCalendar, formatShortMonthDay} from "../fulcrum/utils/dates";
	import {resolveProjectAccentCss} from "../fulcrum/utils/projectVisual";
	import {handleProjectAssignDrop, isProjectAssignDrag} from "../fulcrum/tasks/projectDrop";
	import {
		FULCRUM_SIDEBAR_PROJECT_MIME,
		projectDragKey,
	} from "../fulcrum/sidebar/sidebarDrag";

	export let p: IndexedProject;
	export let selectedPath: string | null;
	export let onSelectProject: (path: string) => void;
	/** When set, row highlights when path is in the filter selection set. */
	export let filterSelectedPaths: Set<string> | undefined = undefined;
	/** Click toggles view filter instead of navigating. */
	export let projectFilterMode = false;
	export let filterMultiselect = false;
	export let onToggleProjectFilter: ((path: string, additive: boolean) => void) | undefined =
		undefined;
	export let openTaskCount = 0;
	export let upcomingMeetingCount = 0;
	/** Larger card style for dashboard “needs attention” grid. */
	export let tile = false;
	/** When set (e.g. Dashboard / Kanban / Areas), right-click opens Fulcrum actions without opening the project. */
	export let plugin: FulcrumHost | undefined = undefined;
	/** Opens new notes beside Fulcrum when creating from the context menu. */
	export let hoverParentLeaf: WorkspaceLeaf | undefined = undefined;
	/** Enable drag to Kanban board from sidebar. */
	export let sidebarDraggable = false;

	let dropActive = false;

	function onDragOver(ev: DragEvent): void {
		if (!plugin || !isProjectAssignDrag(ev.dataTransfer)) return;
		ev.preventDefault();
		ev.dataTransfer!.dropEffect = "move";
		dropActive = true;
	}

	function onDrop(ev: DragEvent): void {
		dropActive = false;
		if (!plugin || !ev.dataTransfer || !isProjectAssignDrag(ev.dataTransfer)) return;
		ev.preventDefault();
		void handleProjectAssignDrop(plugin, ev.dataTransfer, p);
	}

	function onContextMenu(ev: MouseEvent): void {
		if (!plugin) return;
		showFulcrumProjectCardContextMenu(ev, plugin, p, hoverParentLeaf);
	}

	function areaLabel(project: IndexedProject): string {
		const areaFiles = project.areaFiles ?? [];
		if (areaFiles.length === 0) return "—";
		if (areaFiles.length === 1) {
			const t = project.areaName?.trim();
			return (t && t.length > 0 ? t : areaFiles[0]!.basename.replace(/\.md$/i, "")) || "—";
		}
		return areaFiles.map((f) => f.basename.replace(/\.md$/i, "")).join(", ");
	}

	function reviewIsOverdue(project: IndexedProject): boolean {
		if (!project.nextReview?.trim()) return false;
		const d = daysUntilCalendar(project.nextReview);
		return d !== null && d < 0;
	}

	$: overdue = reviewIsOverdue(p);
	$: accent = resolveProjectAccentCss(p.color);
	$: endDisp = p.endDate?.trim() ? formatShortMonthDay(p.endDate) : "";
	$: reviewDisp = p.nextReview?.trim() ? formatShortMonthDay(p.nextReview) : "";
	$: hasNotifs = overdue || openTaskCount > 0 || upcomingMeetingCount > 0;
	$: hasMeta = Boolean(endDisp || reviewDisp || hasNotifs);
	$: desc = p.description?.trim() ?? "";

	$: filterSelected = filterSelectedPaths?.has(p.file.path) ?? false;
	$: rowActive = projectFilterMode ? filterSelected : selectedPath === p.file.path;

	function activateRow(ev?: MouseEvent): void {
		if (projectFilterMode && onToggleProjectFilter) {
			const additive = Boolean(
				ev && (ev.metaKey || ev.ctrlKey || filterMultiselect),
			);
			onToggleProjectFilter(p.file.path, additive);
			return;
		}
		onSelectProject(p.file.path);
	}

	function onRowKeydown(ev: KeyboardEvent): void {
		if (ev.key !== "Enter" && ev.key !== " ") return;
		ev.preventDefault();
		activateRow();
	}

	function onSidebarDragStart(ev: DragEvent): void {
		if (!sidebarDraggable) return;
		ev.stopPropagation();
		const key = projectDragKey(p);
		ev.dataTransfer?.setData(FULCRUM_SIDEBAR_PROJECT_MIME, key);
		if (ev.dataTransfer) ev.dataTransfer.effectAllowed = "move";
	}
</script>

<!-- div, not button: Obsidian’s default button styles fix height and break multiline rows -->
<div
	role="button"
	tabindex="0"
	class="fulcrum-pl-row"
	class:fulcrum-pl-row--tile={tile}
	class:fulcrum-pl-row--active={rowActive}
	class:fulcrum-pl-row--filter-selected={projectFilterMode && filterSelected}
	class:fulcrum-pl-row--overdue={overdue}
	class:fulcrum-pl-row--drop={dropActive}
	style={`--fulcrum-pl-accent: ${accent}`}
	aria-label={overdue ? `${p.name}, review overdue` : p.name}
	on:click={(e) => activateRow(e)}
	on:keydown={onRowKeydown}
	on:contextmenu={onContextMenu}
	draggable={sidebarDraggable}
	on:dragstart={onSidebarDragStart}
	on:dragover={onDragOver}
	on:dragleave={() => (dropActive = false)}
	on:drop={onDrop}
>
	<div class="fulcrum-pl-row__inner">
		<div class="fulcrum-pl-row__head">
			<span class="fulcrum-pl-row__name">{p.name}</span>
			<span class="fulcrum-pl-row__area">{areaLabel(p)}</span>
		</div>
		{#if desc && tile}
			<p class="fulcrum-pl-row__desc">{desc}</p>
		{/if}
		{#if hasMeta}
			<div class="fulcrum-pl-row__meta">
				{#if endDisp}
					<span class="fulcrum-pl-row__meta-part">End {endDisp}</span>
				{/if}
				{#if endDisp && reviewDisp}
					<span class="fulcrum-pl-row__meta-sep" aria-hidden="true"> · </span>
				{/if}
				{#if reviewDisp}
					<span class="fulcrum-pl-row__meta-part" class:fulcrum-pl-row__meta-part--overdue={overdue}>
						Next {reviewDisp}
					</span>
				{/if}
				{#if hasNotifs}
					{#if endDisp || reviewDisp}
						<span class="fulcrum-pl-row__meta-sep" aria-hidden="true"> · </span>
					{/if}
					<span class="fulcrum-pl-row__notifs" aria-label="Notifications">
						{#if overdue}
							<span class="fulcrum-pl-row__notif fulcrum-pl-row__notif--overdue" title="Review overdue">
								<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="6" cy="15" r="4"/><circle cx="18" cy="15" r="4"/><path d="M2 15h4"/><path d="M6 15l2-7 4 2 4-2 2 7"/><path d="M18 15h4"/></svg>
							</span>
						{/if}
						{#if openTaskCount > 0}
							<span class="fulcrum-pl-row__notif fulcrum-pl-row__notif--tasks" title="{openTaskCount} open task(s)">
								<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="m9 12 2 2 4-4"/></svg>
								<span class="fulcrum-pl-row__notif-count">{openTaskCount}</span>
							</span>
						{/if}
						{#if upcomingMeetingCount > 0}
							<span class="fulcrum-pl-row__notif fulcrum-pl-row__notif--meetings" title="{upcomingMeetingCount} upcoming meeting(s)">
								<svg xmlns="http://www.w3.org/2000/svg" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect width="18" height="18" x="3" y="4" rx="2" ry="2"/><line x1="16" x2="16" y1="2" y2="6"/><line x1="8" x2="8" y1="2" y2="6"/><line x1="3" x2="21" y1="10" y2="10"/></svg>
								<span class="fulcrum-pl-row__notif-count">{upcomingMeetingCount}</span>
							</span>
						{/if}
					</span>
				{/if}
			</div>
		{/if}
	</div>
</div>
