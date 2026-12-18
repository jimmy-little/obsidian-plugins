<script lang="ts">
	import {onDestroy, onMount} from "svelte";
	import type {FulcrumHost} from "../fulcrum/pluginBridge";
	import type {DaybookReminder} from "../daybook/reminders";
	import {reminderTrackedMs} from "../daybook/reminderTimer";
	import {formatTrackedMinutesShort} from "../fulcrum/utils/dates";
	import {timerRevision} from "../fulcrum/stores";

	/** Total time logged on a reminder: a quiet "1h 20m", counting up in seconds while its timer runs. */
	export let plugin: FulcrumHost;
	export let reminder: DaybookReminder;
	export let projectPath: string | null = null;
	export let running = false;

	let text = "";
	let id: number | undefined;
	const update = (): void => {
		const ms = reminderTrackedMs(plugin.timer, reminder, projectPath);
		text = running ? plugin.timer.formatTimeForTimerDisplay(ms) : formatTrackedMinutesShort(Math.round(ms / 60000));
	};
	$: void $timerRevision, reminder, projectPath, running, update();
	onMount(() => {
		id = window.setInterval(() => running && update(), 1000);
	});
	onDestroy(() => {
		if (id != null) window.clearInterval(id);
	});
</script>

{#if text}<span class="fulcrum-reminder-elapsed" class:fulcrum-reminder-elapsed--running={running} title={running ? "Timer running (total time logged)" : "Time logged"}>{text}</span>{/if}
