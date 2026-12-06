<script lang="ts">
	import type {FulcrumHost} from "../fulcrum/pluginBridge";
	import FulcrumLeafToolbar from "./FulcrumLeafToolbar.svelte";
	import DashboardWeatherBadge from "./DashboardWeatherBadge.svelte";

	export let plugin: FulcrumHost;
</script>

<header class="fulcrum-dashboard__header">
	<h1>Fulcrum</h1>
	<div class="fulcrum-dashboard__actions">
		<DashboardWeatherBadge {plugin} />
		<FulcrumLeafToolbar {plugin} />
	</div>
</header>
