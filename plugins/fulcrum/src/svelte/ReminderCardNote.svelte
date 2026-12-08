<script lang="ts">
	import {Notice, Platform, setIcon} from "obsidian";
	import type {FulcrumHost} from "../fulcrum/pluginBridge";
	import type {IndexedProject} from "../fulcrum/types";
	import type {RemindersBridge} from "../conduit/remindersBridge";
	import type {DaybookReminder} from "../daybook/reminders";
	import {markReminderCompleted} from "../daybook/reminderOverlay";
	import {linkLabel, reminderDueText} from "../daybook/reminderCard";
	import {entryIsForReminder, toggleReminderTimer} from "../daybook/reminderTimer";
	import {taskStatusRingCss} from "../fulcrum/utils/taskAgendaDisplay";
	import {resolveProjectAccentCss} from "../fulcrum/utils/projectVisual";
	import {timerRevision} from "../fulcrum/stores";
	import TaskCardTimerSlot from "./TaskCardTimerSlot.svelte";

	/**
	 * An Apple Reminder drawn with TaskCardNote's markup and classes (same styling, same play chip and timer
	 * slot). Its time is logged on `project`'s note, labelled with the reminder title.
	 */
	export let plugin: FulcrumHost;
	export let reminder: DaybookReminder;
	export let bridge: RemindersBridge | null = null;
	/** The project the reminder's list is linked to: owns the accent colour and the tracked time. */
	export let project: IndexedProject | null = null;
	export let depth = 0;
	export let subtaskCount = 0;
	export let showProject = false;
	export let compact = false;
	export let onChanged: () => void | Promise<void> = () => {};

	let busy = false;

	function bindIcon(node: HTMLElement, name: string) {
		setIcon(node, name);
		return {
			update(next: string) {
				node.empty();
				setIcon(node, next);
			},
			destroy() {
				node.empty();
			},
		};
	}

	$: void $timerRevision;
	$: projectPath = project?.file.path ?? null;
	$: activeEntry = projectPath ? plugin.timer.findActiveEntryForFile(projectPath) : null;
	$: timerActive = entryIsForReminder(activeEntry, reminder.title);
	$: due = reminderDueText(reminder);
	$: ring = taskStatusRingCss({dueDate: reminder.due_date ?? undefined, priority: reminder.priority ?? undefined}, false);
	$: accent = project?.color ? resolveProjectAccentCss(project.color) : "var(--interactive-accent)";
	$: canToggle = !!bridge;
	$: rowClass = [
		"fulcrum-task-card",
		"fulcrum-task-card--reminder",
		reminder.completed ? "fulcrum-task-card--completed" : "",
		depth > 0 ? "fulcrum-task-card--reminder-subtask" : "",
		compact ? "fulcrum-task-card--compact" : "",
	]
		.filter(Boolean)
		.join(" ");

	function openInReminders(ev: Event): void {
		ev.preventDefault();
		ev.stopPropagation();
		window.open(reminder.reminders_url);
	}

	function onKey(ev: KeyboardEvent, action: (e: Event) => void): void {
		if (ev.key !== "Enter" && ev.key !== " ") return;
		ev.preventDefault();
		action(ev);
	}

	async function toggleDone(ev: Event): Promise<void> {
		ev.preventDefault();
		ev.stopPropagation();
		if (!bridge || busy) return;
		busy = true;
		try {
			if (reminder.completed) await bridge.reopen(reminder.uuid);
			else await bridge.complete(reminder.uuid);
			markReminderCompleted(reminder.uuid, !reminder.completed);
			// Push to Daybook now so the refresh shows it, rather than waiting for the bridge.
			await bridge.mirrorSync?.().catch(() => undefined);
			await onChanged();
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			new Notice(msg.length < 120 ? msg : "Could not update the reminder.");
		} finally {
			busy = false;
		}
	}

	async function toggleTimer(ev: Event): Promise<void> {
		ev.preventDefault();
		ev.stopPropagation();
		if (!project) return;
		try {
			await toggleReminderTimer(plugin, {name: project.name, filePath: project.file.path}, reminder.title);
		} catch (e) {
			new Notice(e instanceof Error ? e.message : "Could not start the timer.");
		}
	}
</script>

<div
	role="group"
	aria-label={`Reminder: ${reminder.title}`}
	class={rowClass}
	data-source="reminder"
	style={`--fulcrum-task-border: ${accent};`}
>
	<div class="fulcrum-task-card__main-row">
		<div
			role="button"
			tabindex={canToggle ? 0 : -1}
			aria-label={reminder.completed ? "Reopen" : "Complete"}
			class="fulcrum-task-card__status-dot"
			class:fulcrum-task-card__status-dot--done={reminder.completed}
			class:fulcrum-task-card__status-dot--readonly={!canToggle}
			class:is-busy={busy}
			style={reminder.completed ? undefined : `color: ${ring}`}
			title={canToggle
				? reminder.completed
					? "Reopen in Reminders"
					: "Complete in Reminders"
				: Platform.isDesktopApp
					? "Fulcrum Bridge isn't reachable. Open it in Reminders to change it."
					: "Tick it off in Reminders (changes go through Fulcrum Bridge on the Mac)."}
			on:click={toggleDone}
			on:keydown={(e) => onKey(e, toggleDone)}
		>
			{#if reminder.completed}
				<span class="fulcrum-task-card__check-icon" aria-hidden="true">✓</span>
			{:else}
				<span class="fulcrum-task-card__in-progress-icon" use:bindIcon={"circle"} aria-hidden="true"></span>
			{/if}
		</div>
		<div class="fulcrum-task-card__content">
			<div
				role="button"
				tabindex="0"
				class="fulcrum-task-card__title"
				title="Open in Reminders"
				on:click={openInReminders}
				on:keydown={(e) => onKey(e, openInReminders)}
			>
				<span class="fulcrum-task-card__title-text">{reminder.title}</span>
				{#if reminder.flagged}
					<span class="fulcrum-task-card__reminder-flag" title="Flagged" use:bindIcon={"flag"}></span>
				{/if}
				{#if reminder.recurrence}
					<span class="fulcrum-task-card__recur-icon" title="Recurring">↻</span>
				{/if}
				{#if subtaskCount > 0}
					<span class="fulcrum-task-card__subtask-badge" title="Subtasks">{subtaskCount}</span>
				{/if}
			</div>
			<div class="fulcrum-task-card__metadata">
				<div class="fulcrum-task-card__metadata-chips">
					<span class="fulcrum-task-card__source-kind" title="Apple Reminder" aria-label="Apple Reminder">
						<span class="fulcrum-task-card__source-kind-icon" use:bindIcon={"list-todo"} aria-hidden="true"></span>
					</span>
					{#if due.text}
						<span
							class="fulcrum-task-card__meta-chip fulcrum-task-card__due"
							class:fulcrum-task-card__due--overdue={due.kind === "overdue"}
							class:fulcrum-task-card__due--today={due.kind === "today"}
							title="Due"
						>
							<svg class="fulcrum-task-card__meta-icon" viewBox="0 0 24 24" aria-hidden="true">
								<rect x="3" y="4" width="18" height="18" rx="2" fill="none" stroke="currentColor" stroke-width="2" />
								<path d="M16 2v4M8 2v4M3 10h18" fill="none" stroke="currentColor" stroke-width="2" />
							</svg>
							<span>{due.text}</span>
						</span>
					{/if}
					{#if showProject}
						<span class="fulcrum-task-card__meta-chip fulcrum-task-card__project" title="Reminders list">
							<span>{project ? project.name : reminder.list}</span>
						</span>
					{/if}
					{#each reminder.tags as tag (tag)}
						<span class="fulcrum-task-card__meta-chip fulcrum-task-card__tag">#{tag}</span>
					{/each}
					{#if reminder.url}
						<a
							class="fulcrum-task-card__meta-chip fulcrum-task-card__reminder-link"
							href={reminder.url}
							on:click|stopPropagation>{linkLabel(reminder.url)}</a
						>
					{/if}
					{#if project}
						<span
							role="button"
							tabindex="0"
							class="fulcrum-task-card__meta-chip fulcrum-task-card__start-timer"
							class:fulcrum-task-card__start-timer--active={timerActive}
							title={timerActive ? "Stop timer" : "Start timer"}
							aria-label={timerActive ? "Stop timer" : "Start timer"}
							on:click={toggleTimer}
							on:keydown={(e) => onKey(e, toggleTimer)}
						>
							<span
								class="fulcrum-task-card__start-timer-icon"
								use:bindIcon={timerActive ? "square" : "play"}
								aria-hidden="true"
							></span>
						</span>
					{/if}
				</div>
			</div>
			{#if reminder.notes?.trim() && !compact}
				<div class="fulcrum-task-card__reminder-notes">{reminder.notes.trim()}</div>
			{/if}
		</div>
		{#if timerActive && projectPath}
			<TaskCardTimerSlot {plugin} filePath={projectPath} showStop={true} showAdjustControls={true} placement="row" />
		{/if}
	</div>
</div>
