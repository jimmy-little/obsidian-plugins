<script lang="ts">
	import type {WorkspaceLeaf} from "obsidian";
	import type {FulcrumHost} from "../fulcrum/pluginBridge";
	import type {FulcrumSettings} from "../fulcrum/settingsDefaults";
	import {parseList} from "../fulcrum/settingsDefaults";
	import {settingsRevision} from "../fulcrum/stores";
	import type {IndexedArea} from "../fulcrum/types";
	import type {ProjectHealthSummary} from "../fulcrum/utils/dashboardProjectHealth";
	import {
		filterProjectSummaries,
		groupProjectSummaries,
		projectStatusOptions,
	} from "../fulcrum/utils/dashboardProjectGroups";
	import {
		loadCollapsedGroupKeys,
		saveCollapsedGroupKeys,
		toggleCollapsedGroupKey,
	} from "../fulcrum/utils/collapsibleGroups";
	import ProjectHealthGrid from "./ProjectHealthGrid.svelte";
	import FulcrumCollapsibleHead from "./shared/FulcrumCollapsibleHead.svelte";

	const SECTION_COLLAPSED_KEY = "fulcrum-dashboard-projects-collapsed";
	const GROUPS_COLLAPSED_KEY = "fulcrum-dashboard-project-groups-collapsed";
	const STATUS_FILTER_KEY = "fulcrum-dashboard-projects-status";

	export let plugin: FulcrumHost;
	export let hoverParentLeaf: WorkspaceLeaf | undefined = undefined;
	/** Health summaries after the stat-tile filter; this component adds status / search / sort / group. */
	export let healthSummaries: ProjectHealthSummary[];
	export let areas: IndexedArea[];

	function readFlag(key: string): boolean {
		try {
			return localStorage.getItem(key) === "1";
		} catch {
			return false;
		}
	}

	let sectionCollapsed = readFlag(SECTION_COLLAPSED_KEY);
	let collapsedGroupKeys = loadCollapsedGroupKeys(GROUPS_COLLAPSED_KEY);
	let query = "";
	let statusFilter: string | null = (() => {
		try {
			return localStorage.getItem(STATUS_FILTER_KEY) || null;
		} catch {
			return null;
		}
	})();

	function toggleSection(): void {
		sectionCollapsed = !sectionCollapsed;
		try {
			localStorage.setItem(SECTION_COLLAPSED_KEY, sectionCollapsed ? "1" : "0");
		} catch {
			/* ignore */
		}
	}

	function toggleGroup(key: string): void {
		collapsedGroupKeys = toggleCollapsedGroupKey(collapsedGroupKeys, key);
		saveCollapsedGroupKeys(GROUPS_COLLAPSED_KEY, collapsedGroupKeys);
	}

	function onStatusChange(ev: Event): void {
		const v = (ev.currentTarget as HTMLSelectElement).value;
		statusFilter = v || null;
		try {
			if (statusFilter) localStorage.setItem(STATUS_FILTER_KEY, statusFilter);
			else localStorage.removeItem(STATUS_FILTER_KEY);
		} catch {
			/* ignore */
		}
	}

	// Group / sort share the sidebar's settings, so both views stay in step.
	$: sRev = $settingsRevision;
	$: groupBy = (void sRev, plugin.settings.dashboardActiveProjectsGroupBy);
	$: sortBy = (void sRev, plugin.settings.projectSidebarSortBy);
	$: sortDir = (void sRev, plugin.settings.projectSidebarSortDir);
	$: statusOrder = (void sRev, parseList(plugin.settings.projectStatuses).map((s) => s.toLowerCase()));

	$: statusOptions = projectStatusOptions(healthSummaries);
	// A saved status that no longer exists shouldn't silently hide everything.
	$: effectiveStatus =
		statusFilter && statusOptions.some((o) => o.key === statusFilter) ? statusFilter : null;
	$: filtered = filterProjectSummaries(healthSummaries, {status: effectiveStatus, query});
	$: groups = groupProjectSummaries(filtered, {groupBy, sortBy, sortDir, areas, statusOrder});
	$: emptyMessage =
		healthSummaries.length > 0 && filtered.length === 0
			? "No projects match the current filters."
			: "No active projects.";

	async function onGroupByChange(ev: Event): Promise<void> {
		await plugin.patchSettings({
			dashboardActiveProjectsGroupBy: (ev.currentTarget as HTMLSelectElement)
				.value as FulcrumSettings["dashboardActiveProjectsGroupBy"],
		});
	}

	async function onSortByChange(ev: Event): Promise<void> {
		await plugin.patchSettings({
			projectSidebarSortBy: (ev.currentTarget as HTMLSelectElement)
				.value as FulcrumSettings["projectSidebarSortBy"],
		});
	}

	async function toggleSortDir(): Promise<void> {
		await plugin.patchSettings({projectSidebarSortDir: sortDir === "asc" ? "desc" : "asc"});
	}
</script>

<section class="fulcrum-section fulcrum-dash-projects">
	<div class="fulcrum-dash-projects__head">
		<FulcrumCollapsibleHead
			title="Projects"
			suffix={`(${filtered.length}${filtered.length !== healthSummaries.length ? ` of ${healthSummaries.length}` : ""})`}
			expanded={!sectionCollapsed}
			onToggle={toggleSection}
		/>
	</div>

	{#if !sectionCollapsed}
		<div class="fulcrum-dash-projects__toolbar" role="group" aria-label="Project filters">
			<input
				type="search"
				class="fulcrum-dash-projects__search"
				placeholder="Filter projects…"
				aria-label="Filter projects by name or area"
				bind:value={query}
			/>
			<select
				class="dropdown"
				aria-label="Filter by status"
				value={effectiveStatus ?? ""}
				on:change={onStatusChange}
			>
				<option value="">All statuses</option>
				{#each statusOptions as o (o.key)}
					<option value={o.key}>{o.label}</option>
				{/each}
			</select>
			<div class="fulcrum-dash-projects__pair">
				<select class="dropdown" aria-label="Sort projects by" value={sortBy} on:change={(e) => void onSortByChange(e)}>
					<option value="end">Launch date</option>
					<option value="nextReview">Next review</option>
					<option value="rank">Rank</option>
					<option value="name">Name</option>
				</select>
				<button
					type="button"
					class="fulcrum-dash-projects__dir"
					title={sortDir === "asc" ? "Ascending (click for descending)" : "Descending (click for ascending)"}
					aria-label={sortDir === "asc" ? "Sort ascending, switch to descending" : "Sort descending, switch to ascending"}
					on:click={() => void toggleSortDir()}
				>
					{sortDir === "asc" ? "↑" : "↓"}
				</button>
			</div>
			<select class="dropdown" aria-label="Group projects by" value={groupBy} on:change={(e) => void onGroupByChange(e)}>
				<option value="area">Group: Area</option>
				<option value="status">Group: Status</option>
				<option value="reviewDue">Group: Review due</option>
				<option value="none">No grouping</option>
			</select>
		</div>

		{#if groups.length === 0}
			<p class="fulcrum-muted">{emptyMessage}</p>
		{:else if groupBy === "none"}
			<ProjectHealthGrid {plugin} {hoverParentLeaf} healthSummaries={groups[0]?.summaries ?? []} {emptyMessage} />
		{:else}
			{#each groups as g (g.key)}
				{@const gKey = `${groupBy}:${g.key}`}
				{@const collapsed = collapsedGroupKeys.has(gKey)}
				<div class="fulcrum-dash-projects__group">
					<FulcrumCollapsibleHead
						title={g.label}
						areaIcon={groupBy === "area" ? g.icon : undefined}
						suffix={`(${g.summaries.length})`}
						expanded={!collapsed}
						onToggle={() => toggleGroup(gKey)}
					/>
					{#if !collapsed}
						<ProjectHealthGrid {plugin} {hoverParentLeaf} healthSummaries={g.summaries} />
					{/if}
				</div>
			{/each}
		{/if}
	{/if}
</section>
