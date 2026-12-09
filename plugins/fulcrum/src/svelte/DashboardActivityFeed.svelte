<script lang="ts">
	import type {WorkspaceLeaf} from "obsidian";
	import type {FulcrumHost} from "../fulcrum/pluginBridge";
	import {groupActivityRowsByDay, type ActivityRowModel} from "../fulcrum/utils/projectActivity";
	import {isActivityFeedPreviewKind} from "../fulcrum/loadActivityFeedPreviews";
	import ActivityRow from "./ActivityRow.svelte";

	export let rows: ActivityRowModel[];
	export let plugin: FulcrumHost;
	export let hoverParentLeaf: WorkspaceLeaf | undefined = undefined;
	export let previews: Record<string, string> = {};
	/** Overrides each row's own accent color — for single-project feeds, whose rows don't carry one. */
	export let accentColorCss: string | undefined = undefined;
	export let emptyMessage = "No activity in the configured period across active projects.";

	$: dayGroups = groupActivityRowsByDay(rows);
</script>

{#if rows.length === 0}
	<p class="fulcrum-muted">{emptyMessage}</p>
{:else}
	<div class="fulcrum-activity-feed">
		{#each dayGroups as group (group.label + group.rows[0]?.id)}
			<div class="fulcrum-activity-feed__day">
				<h3 class="fulcrum-activity-feed__day-label">{group.label}</h3>
				<ul class="fulcrum-activity-list fulcrum-activity-list--timeline">
					{#each group.rows as row (row.id)}
						<li>
							<ActivityRow
								variant="timeline"
								title={row.title}
								chips={row.chips}
								kind={row.kind}
								task={row.task}
								timelineEmoji={row.timelineEmoji}
								whenClick={row.open}
								{plugin}
								{hoverParentLeaf}
								hoverPath={row.hoverPath}
								sourcePath={row.sourcePath}
								onContinue={row.onContinue}
								suppressHoverPreview={true}
								accentColorCss={accentColorCss ?? row.accentColorCss}
								bodyPreview={row.hoverPath && isActivityFeedPreviewKind(row.kind)
									? previews[row.hoverPath]
									: undefined}
								previewAccentCss={accentColorCss ?? row.accentColorCss}
							/>
						</li>
					{/each}
				</ul>
			</div>
		{/each}
	</div>
{/if}
