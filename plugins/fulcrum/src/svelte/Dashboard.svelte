<script lang="ts">
	import type {WorkspaceLeaf} from "obsidian";
	import type {FulcrumHost} from "../fulcrum/pluginBridge";
	import DashboardMain from "./DashboardMain.svelte";
	import DashboardHeader from "./DashboardHeader.svelte";
	import FulcrumGlobalFilterStrip from "./shared/FulcrumGlobalFilterStrip.svelte";

	export let plugin: FulcrumHost;
	export let hoverParentLeaf: WorkspaceLeaf | undefined = undefined;
</script>

<div class="fulcrum-dashboard fulcrum-standalone-with-filter">
	<div class="fulcrum-standalone-with-filter__main">
		<DashboardHeader {plugin} />

		<DashboardMain {plugin} {hoverParentLeaf} />
	</div>
	<FulcrumGlobalFilterStrip {plugin} />
</div>
