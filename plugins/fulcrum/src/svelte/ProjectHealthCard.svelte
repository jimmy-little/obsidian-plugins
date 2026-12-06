<script lang="ts">
	import type {WorkspaceLeaf} from "obsidian";
	import type {FulcrumHost} from "../fulcrum/pluginBridge";
	import {showFulcrumProjectCardContextMenu} from "../fulcrum/projectCardContextMenu";
	import {formatShortMonthDay} from "../fulcrum/utils/dates";
	import type {ProjectHealthSummary} from "../fulcrum/utils/dashboardProjectHealth";
	import type {IndexedProject} from "../fulcrum/types";

	export let summary: ProjectHealthSummary;
	export let onSelect: (path: string) => void;
	export let plugin: FulcrumHost | undefined = undefined;
	export let hoverParentLeaf: WorkspaceLeaf | undefined = undefined;

	$: p = summary.project;
	$: rollup = summary.rollup;
	$: accent = rollup.accentColorCss;
	$: statusLabel = p.status?.trim() ? p.status.replace(/\b\w/g, (c) => c.toUpperCase()) : "";
	$: endDisp = p.endDate?.trim() ? formatShortMonthDay(p.endDate) : "";
	$: reviewDisp = p.nextReview?.trim() ? formatShortMonthDay(p.nextReview) : "";

	// Takes `project` as an explicit argument (rather than closing over `p`) so Svelte's
	// static dependency analysis can see `p` is a dependency of `$: area = areaLabel(p)`
	// below — a niladic call here would run once at construction, before `p` is ever set.
	function areaLabel(project: IndexedProject): string {
		const areaFiles = project.areaFiles ?? [];
		if (areaFiles.length === 0) return "";
		if (areaFiles.length === 1) {
			const t = project.areaName?.trim();
			return (t && t.length > 0 ? t : areaFiles[0]!.basename.replace(/\.md$/i, "")) || "";
		}
		return areaFiles.map((f) => f.basename.replace(/\.md$/i, "")).join(", ");
	}

	$: area = areaLabel(p);

	$: activityBlurb = summary.daysSinceActivity == null
		? "No recent activity"
		: summary.daysSinceActivity === 0
			? "Active today"
			: `${summary.daysSinceActivity}d since last activity`;

	function onContextMenu(ev: MouseEvent): void {
		if (!plugin) return;
		showFulcrumProjectCardContextMenu(ev, plugin, p, hoverParentLeaf);
	}

	function activate(): void {
		onSelect(p.file.path);
	}

	function onKeydown(ev: KeyboardEvent): void {
		if (ev.key !== "Enter" && ev.key !== " ") return;
		ev.preventDefault();
		activate();
	}
</script>

<div
	role="button"
	tabindex="0"
	class="fulcrum-phc"
	class:fulcrum-phc--blocked={summary.blocked}
	style={`--fulcrum-phc-accent: ${accent}`}
	aria-label={p.name}
	on:click={activate}
	on:keydown={onKeydown}
	on:contextmenu={onContextMenu}
>
	<div class="fulcrum-phc__head">
		<span class="fulcrum-phc__name">{p.name}</span>
		{#if area}
			<span class="fulcrum-phc__area">{area}</span>
		{/if}
	</div>

	<div class="fulcrum-phc__badges">
		{#if statusLabel}
			<span class="fulcrum-phc__badge fulcrum-phc__badge--status">{statusLabel}</span>
		{/if}
		{#if summary.blocked}
			<span class="fulcrum-phc__badge fulcrum-phc__badge--blocked">Blocked</span>
		{/if}
		{#if summary.reviewOverdue}
			<span class="fulcrum-phc__badge fulcrum-phc__badge--review">Review overdue</span>
		{/if}
		{#if summary.dueStatus === "overdue"}
			<span class="fulcrum-phc__badge fulcrum-phc__badge--overdue">Overdue {endDisp}</span>
		{:else if summary.dueStatus === "dueSoon"}
			<span class="fulcrum-phc__badge fulcrum-phc__badge--due-soon">Due {endDisp}</span>
		{/if}
		{#if summary.quiet}
			<span class="fulcrum-phc__badge fulcrum-phc__badge--quiet">Quiet</span>
		{/if}
	</div>

	<div class="fulcrum-phc__progress">
		<div class="fulcrum-phc__progress-bar">
			<div class="fulcrum-phc__progress-fill" style={`width: ${rollup.completionRatio}%`}></div>
		</div>
		<span class="fulcrum-phc__progress-label">{rollup.doneTasks}/{rollup.totalTasks} tasks</span>
	</div>

	{#if summary.nextAction}
		<p class="fulcrum-phc__next-action">
			<span class="fulcrum-phc__next-action-kind">{summary.nextAction.kind === "task" ? "Next" : "Review"}</span>
			{summary.nextAction.label}
		</p>
	{/if}

	<div class="fulcrum-phc__foot">
		{#if reviewDisp && !summary.reviewOverdue}
			<span class="fulcrum-phc__foot-part">Review {reviewDisp}</span>
		{/if}
		<span class="fulcrum-phc__foot-part fulcrum-phc__foot-part--activity">{activityBlurb}</span>
	</div>
</div>
