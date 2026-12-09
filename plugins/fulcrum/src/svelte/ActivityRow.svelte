<script lang="ts">
	import type {WorkspaceLeaf} from "obsidian";
	import type {FulcrumHost} from "../fulcrum/pluginBridge";
	import type {IndexedTask} from "../fulcrum/types";
	import {showFulcrumTaskContextMenu} from "../fulcrum/taskContextMenu";
	import type {ActivityChip} from "../fulcrum/utils/projectActivity";
	import {statusChipTone, typeChipTone} from "../fulcrum/utils/activityChipTone";

	export let title: string;
	export let chips: ActivityChip[] = [];
	export let kind: "note" | "task" | "log" | "meeting" | "time";
	/** When set on task rows, enables the Fulcrum task context menu. */
	export let task: IndexedTask | undefined = undefined;
	export let whenClick: () => void;
	/** Time rows of a stopped entry: shows a play button that continues it. */
	export let onContinue: (() => void) | undefined = undefined;
	export let plugin: FulcrumHost;
	export let hoverParentLeaf: WorkspaceLeaf | undefined = undefined;
	export let hoverPath: string | undefined = undefined;
	/** Note path used to resolve links in the title when there is no hoverPath (e.g. log rows). */
	export let sourcePath: string | undefined = undefined;
	/** When true, do not trigger Obsidian page hover-preview on this row (e.g. Activity feeds with inline previews). */
	export let suppressHoverPreview = false;
	export let variant: "default" | "timeline" | "icon" = "default";
	/** Optional CSS color for timeline node/stem (e.g. project color in aggregated feed). */
	export let accentColorCss: string | undefined = undefined;
	/** When set on a note row, replaces the file icon inside the timeline circle. */
	export let timelineEmoji: string | undefined = undefined;
	/** Markdown excerpt under the title (e.g. feed preview); rendered by the plugin. */
	export let bodyPreview: string | undefined = undefined;
	/** Left accent on the preview card (e.g. project color CSS). */
	export let previewAccentCss: string | undefined = undefined;

	let hoverTimeout: ReturnType<typeof setTimeout> | null = null;
	let titleHost: HTMLElement | undefined;
	let previewHost: HTMLElement | undefined;
	let previewRenderChain: Promise<void> = Promise.resolve();

	// Rows without a note path (log entries in aggregated feeds) still render markdown; links resolve vault-wide.
	$: titleSourcePath = hoverPath ?? sourcePath ?? "";
	$: titleHasWikilinks = /\[\[[^\]]+\]\]/.test(title);
	let titleRenderToken = 0;
	let titleRenderChain: Promise<void> = Promise.resolve();

	function onHover(ev: MouseEvent): void {
		if (suppressHoverPreview || !hoverPath || !hoverParentLeaf) return;
		const delay = plugin.settings.hoverPreviewDelayMs ?? 0;
		if (delay <= 0) {
			plugin.triggerFulcrumHoverLink(
				ev,
				hoverParentLeaf,
				ev.currentTarget as HTMLElement,
				hoverPath,
			);
			return;
		}
		hoverTimeout = window.setTimeout(() => {
			hoverTimeout = null;
			plugin.triggerFulcrumHoverLink(
				ev,
				hoverParentLeaf,
				ev.currentTarget as HTMLElement,
				hoverPath,
			);
		}, delay);
	}

	function onHoverCancel(): void {
		if (hoverTimeout) {
			clearTimeout(hoverTimeout);
			hoverTimeout = null;
		}
	}

	function onRowKeydown(ev: KeyboardEvent): void {
		if (ev.key !== "Enter" && ev.key !== " ") return;
		ev.preventDefault();
		whenClick();
	}

	function onRowClick(ev: MouseEvent): void {
		const target = ev.target as HTMLElement | null;
		const link = target?.closest<HTMLElement>(".fulcrum-activity-row__title a.internal-link");
		if (link) {
			// Title wikilinks open their note directly (not the row's own target).
			const href = link.getAttribute("data-href") || link.getAttribute("href");
			if (href) {
				ev.preventDefault();
				ev.stopPropagation();
				void plugin.app.workspace.openLinkText(href, titleSourcePath, ev.metaKey || ev.ctrlKey);
			}
			return;
		}
		if (target?.closest(".fulcrum-activity-row__preview a, .fulcrum-activity-row__title a")) return;
		whenClick();
	}

	function onContextMenu(ev: MouseEvent): void {
		if (kind !== "task" || !task) return;
		showFulcrumTaskContextMenu(ev, plugin, task, hoverParentLeaf);
	}

	$: if (titleHost) {
		const host = titleHost;
		const t = title;
		const path = titleSourcePath;
		const token = ++titleRenderToken;
		{
			// Serialize renders and drop superseded ones so concurrent runs never append twice.
			titleRenderChain = titleRenderChain.then(async () => {
				if (token !== titleRenderToken || !host.isConnected) return;
				await plugin.renderActivityTitleInline(host, path, t);
			});
		}
	}

	$: if (previewHost && bodyPreview && hoverPath) {
		const host = previewHost;
		const path = hoverPath;
		const md = bodyPreview;
		previewRenderChain = previewRenderChain.then(async () => {
			if (!host.isConnected) return;
			host.empty();
			await plugin.renderActivityBodyPreview(host, path, md);
		});
	}
</script>

<div
	role="button"
	tabindex="0"
	class="fulcrum-activity-row"
	class:fulcrum-activity-row--timeline={variant === "timeline"}
	class:fulcrum-activity-row--icon={variant === "icon"}
	data-fulcrum-activity-kind={kind}
	on:click={onRowClick}
	on:keydown={onRowKeydown}
	on:contextmenu={onContextMenu}
	on:mouseenter={onHover}
	on:mouseleave={onHoverCancel}
>
	{#if variant === "timeline" || variant === "icon"}
		<div
			class="fulcrum-activity-timeline__track"
			class:fulcrum-activity-timeline__track--icon-only={variant === "icon"}
			class:fulcrum-activity-timeline__track--accent={!!accentColorCss}
			aria-hidden="true"
			style={accentColorCss ? `--fulcrum-row-accent: ${accentColorCss};` : undefined}
		>
			<div class="fulcrum-activity-timeline__stem fulcrum-activity-timeline__stem--before"></div>
			<div
				class="fulcrum-activity-timeline__node"
				class:fulcrum-activity-timeline__node--emoji={(kind === "note" || kind === "log") && !!timelineEmoji}
			>
				{#if kind === "task"}
					<svg class="fulcrum-activity-timeline__icon" viewBox="0 0 24 24" aria-hidden="true">
						<path
							d="M20 6 9 17l-5-5"
							fill="none"
							stroke="currentColor"
							stroke-width="2.25"
							stroke-linecap="round"
							stroke-linejoin="round"
						/>
					</svg>
				{:else if kind === "meeting"}
					<svg class="fulcrum-activity-timeline__icon" viewBox="0 0 24 24" aria-hidden="true">
						<rect
							x="3"
							y="4"
							width="18"
							height="18"
							rx="2"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
						/>
						<path d="M16 2v4M8 2v4M3 10h18" fill="none" stroke="currentColor" stroke-width="2" />
					</svg>
				{:else if kind === "time"}
					<svg class="fulcrum-activity-timeline__icon" viewBox="0 0 24 24" aria-hidden="true">
						<circle cx="12" cy="13" r="8" fill="none" stroke="currentColor" stroke-width="2" />
						<path d="M12 9v4l2.5 2.5M10 2h4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
					</svg>
				{:else if kind === "log" && timelineEmoji}
					<span class="fulcrum-activity-timeline__emoji" aria-hidden="true">{timelineEmoji}</span>
				{:else if kind === "log"}
					<svg class="fulcrum-activity-timeline__icon" viewBox="0 0 24 24" aria-hidden="true">
						<rect
							x="3"
							y="4"
							width="12"
							height="16"
							rx="2"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
						/>
						<path d="M6 9h6M6 13h6M6 17h5" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" />
						<path
							d="m16 3 5 5-7 7H9v-4l7-7Z"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							stroke-linejoin="round"
						/>
					</svg>
				{:else if kind === "note" && timelineEmoji}
					<span class="fulcrum-activity-timeline__emoji" aria-hidden="true">{timelineEmoji}</span>
				{:else}
					<svg class="fulcrum-activity-timeline__icon" viewBox="0 0 24 24" aria-hidden="true">
						<path
							d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2Z"
							fill="none"
							stroke="currentColor"
							stroke-width="2"
							stroke-linejoin="round"
						/>
						<path d="M14 2v6h6" fill="none" stroke="currentColor" stroke-width="2" />
						<path d="M8 13h8M8 17h8M8 9h4" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
					</svg>
				{/if}
			</div>
			<div class="fulcrum-activity-timeline__stem fulcrum-activity-timeline__stem--after"></div>
		</div>
	{/if}
	<div class="fulcrum-activity-row__body">
		{#if onContinue}
			<button
				type="button"
				class="fulcrum-activity-row__continue"
				aria-label="Continue this timer"
				title="Continue (starts a new entry)"
				on:click|stopPropagation={onContinue}
				on:keydown|stopPropagation
			>
				<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 4.5v15l12-7.5z" fill="currentColor" /></svg>
			</button>
		{/if}
		<div
			class="fulcrum-activity-row__title"
			class:fulcrum-activity-row__title--wikilinks={titleHasWikilinks}
			bind:this={titleHost}
		></div>
		{#if chips.length > 0}
			<div class="fulcrum-activity-row__meta">
				{#each chips as c}
					{#if c.kind === "date"}
						<span class="fulcrum-activity-chip fulcrum-activity-chip--date">
							<svg class="fulcrum-activity-chip__icon" viewBox="0 0 24 24" aria-hidden="true">
								<rect x="3" y="4" width="18" height="18" rx="2" fill="none" stroke="currentColor" stroke-width="2" />
								<path d="M16 2v4M8 2v4M3 10h18" fill="none" stroke="currentColor" stroke-width="2" />
							</svg>
							{c.label}
						</span>
					{:else if c.kind === "type"}
						<span class="fulcrum-activity-chip fulcrum-activity-chip--type" data-tone={typeChipTone(c.label)}>{c.label}</span>
					{:else if c.kind === "tag"}
						<span class="fulcrum-activity-chip fulcrum-activity-chip--tag" data-tag-value={c.label.replace(/^#/, "")}>{c.label}</span>
					{:else if c.kind === "tracked"}
						<span class="fulcrum-activity-chip fulcrum-activity-chip--tracked">
							<svg class="fulcrum-activity-chip__icon" viewBox="0 0 24 24" aria-hidden="true">
								<path d="M5 3h14M6 3v3a7 7 0 0 0 6 6.92A7 7 0 0 0 18 6V3M6 21v-3a7 7 0 0 1 6-6.92A7 7 0 0 1 18 18v3M5 21h14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
							</svg>
							{c.label}
						</span>
					{:else if c.kind === "status"}
						<span class="fulcrum-activity-chip fulcrum-activity-chip--status" data-tone={statusChipTone(c.label)}>{c.label}</span>
					{:else if c.kind === "project"}
						<span class="fulcrum-activity-chip fulcrum-activity-chip--project">{c.label}</span>
					{:else if c.kind === "fileTouch"}
						<span class="fulcrum-activity-chip fulcrum-activity-chip--file-touch">
							<svg class="fulcrum-activity-chip__icon" viewBox="0 0 24 24" aria-hidden="true">
								<path
									d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z"
									fill="none"
									stroke="currentColor"
									stroke-width="2"
									stroke-linecap="round"
									stroke-linejoin="round"
								/>
								<path d="M9 10h6" fill="none" stroke="currentColor" stroke-width="2" />
								<path d="M12 13V7" fill="none" stroke="currentColor" stroke-width="2" />
								<path d="M9 17h6" fill="none" stroke="currentColor" stroke-width="2" />
							</svg>
							{c.label}
						</span>
					{:else}
						<span class="fulcrum-activity-chip">{c.label}</span>
					{/if}
				{/each}
			</div>
		{/if}
		{#if bodyPreview}
			<div
				class="fulcrum-activity-row__preview"
				style={previewAccentCss
					? `--fulcrum-preview-accent: ${previewAccentCss}`
					: undefined}
				bind:this={previewHost}
			></div>
		{/if}
	</div>
</div>
