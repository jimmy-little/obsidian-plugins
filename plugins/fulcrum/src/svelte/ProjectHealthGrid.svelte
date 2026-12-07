<script lang="ts">
	import type {WorkspaceLeaf} from "obsidian";
	import type {FulcrumHost} from "../fulcrum/pluginBridge";
	import type {ProjectHealthSummary} from "../fulcrum/utils/dashboardProjectHealth";
	import ProjectHealthCard from "./ProjectHealthCard.svelte";

	export let plugin: FulcrumHost;
	/** Already loaded, filtered and ordered by the parent: this component only renders the cards. */
	export let healthSummaries: ProjectHealthSummary[];
	export let hoverParentLeaf: WorkspaceLeaf | undefined = undefined;
	export let emptyMessage = "No active projects.";

	function openProjectSummary(path: string): void {
		void plugin.openProjectSummary(path);
	}
</script>

<div class="fulcrum-phg">
	{#if healthSummaries.length === 0}
		<p class="fulcrum-muted">{emptyMessage}</p>
	{:else}
		<div class="fulcrum-phg__grid">
			{#each healthSummaries as summary (summary.project.file.path)}
				<ProjectHealthCard {summary} {plugin} {hoverParentLeaf} onSelect={openProjectSummary} />
			{/each}
		</div>
	{/if}
</div>
