<script lang="ts">
	import type {WorkspaceLeaf} from "obsidian";
	import type {FulcrumHost} from "../fulcrum/pluginBridge";
	import {settingsRevision} from "../fulcrum/stores";
	import {sortIndexedProjects} from "../fulcrum/utils/projectListSort";
	import type {ProjectHealthSummary} from "../fulcrum/utils/dashboardProjectHealth";
	import ProjectHealthCard from "./ProjectHealthCard.svelte";

	export let plugin: FulcrumHost;
	/** Already loaded by the parent (DashboardMain) — this component only sorts + renders it. */
	export let healthSummaries: ProjectHealthSummary[];
	export let hoverParentLeaf: WorkspaceLeaf | undefined = undefined;

	$: sRev = $settingsRevision;
	$: sortedSummaries = ((): ProjectHealthSummary[] => {
		void sRev;
		const byPath = new Map(healthSummaries.map((s) => [s.project.file.path, s]));
		const sortedProjects = sortIndexedProjects(
			healthSummaries.map((s) => s.project),
			plugin.settings.projectSidebarSortBy,
			plugin.settings.projectSidebarSortDir,
		);
		return sortedProjects.map((p) => byPath.get(p.file.path)!);
	})();

	function openProjectSummary(path: string): void {
		void plugin.openProjectSummary(path);
	}
</script>

<div class="fulcrum-phg">
	{#if sortedSummaries.length === 0}
		<p class="fulcrum-muted">No active projects.</p>
	{:else}
		<div class="fulcrum-phg__grid">
			{#each sortedSummaries as summary (summary.project.file.path)}
				<ProjectHealthCard {summary} {plugin} {hoverParentLeaf} onSelect={openProjectSummary} />
			{/each}
		</div>
	{/if}
</div>
