<script lang="ts">
	import type {DashboardStatTiles, StatFilterKey} from "../fulcrum/utils/dashboardProjectHealth";

	export let tiles: DashboardStatTiles;
	/** `null` = showing all active projects (no stat-tile filter applied). */
	export let activeFilter: StatFilterKey | null = null;
	export let onSelectFilter: (key: StatFilterKey | null) => void;
</script>

<div class="fulcrum-hero-row fulcrum-hero-row--hex">
	<button
		type="button"
		class="fulcrum-mega-stat fulcrum-mega-stat--neutral fulcrum-mega-stat--btn"
		class:fulcrum-mega-stat--active={activeFilter === null}
		aria-pressed={activeFilter === null}
		on:click={() => onSelectFilter(null)}
	>
		<div class="fulcrum-mega-stat__value">{tiles.activeCount}</div>
		<div class="fulcrum-mega-stat__label">Active projects</div>
	</button>
	<button
		type="button"
		class="fulcrum-mega-stat fulcrum-mega-stat--neutral fulcrum-mega-stat--btn"
		class:fulcrum-mega-stat--warn={tiles.blockedCount > 0}
		class:fulcrum-mega-stat--active={activeFilter === "blocked"}
		aria-pressed={activeFilter === "blocked"}
		on:click={() => onSelectFilter("blocked")}
	>
		<div class="fulcrum-mega-stat__value">{tiles.blockedCount}</div>
		<div class="fulcrum-mega-stat__label">Blocked</div>
	</button>
	<button
		type="button"
		class="fulcrum-mega-stat fulcrum-mega-stat--neutral fulcrum-mega-stat--btn"
		class:fulcrum-mega-stat--warn={tiles.quietCount > 0}
		class:fulcrum-mega-stat--active={activeFilter === "quiet"}
		aria-pressed={activeFilter === "quiet"}
		on:click={() => onSelectFilter("quiet")}
	>
		<div class="fulcrum-mega-stat__value">{tiles.quietCount}</div>
		<div class="fulcrum-mega-stat__label">Quiet 14+ days</div>
	</button>
	<button
		type="button"
		class="fulcrum-mega-stat fulcrum-mega-stat--neutral fulcrum-mega-stat--btn"
		class:fulcrum-mega-stat--warn={tiles.dueSoonOrOverdueCount > 0}
		class:fulcrum-mega-stat--active={activeFilter === "dueSoonOrOverdue"}
		aria-pressed={activeFilter === "dueSoonOrOverdue"}
		on:click={() => onSelectFilter("dueSoonOrOverdue")}
	>
		<div class="fulcrum-mega-stat__value">{tiles.dueSoonOrOverdueCount}</div>
		<div class="fulcrum-mega-stat__label">Due soon / overdue</div>
	</button>
	<button
		type="button"
		class="fulcrum-mega-stat fulcrum-mega-stat--neutral fulcrum-mega-stat--btn"
		class:fulcrum-mega-stat--warn={tiles.needsReviewCount > 0}
		class:fulcrum-mega-stat--active={activeFilter === "needsReview"}
		aria-pressed={activeFilter === "needsReview"}
		on:click={() => onSelectFilter("needsReview")}
	>
		<div class="fulcrum-mega-stat__value">{tiles.needsReviewCount}</div>
		<div class="fulcrum-mega-stat__label">Needs review</div>
	</button>
	<button
		type="button"
		class="fulcrum-mega-stat fulcrum-mega-stat--neutral fulcrum-mega-stat--btn"
		class:fulcrum-mega-stat--active={activeFilter === "activityThisWeek"}
		aria-pressed={activeFilter === "activityThisWeek"}
		on:click={() => onSelectFilter("activityThisWeek")}
	>
		<div class="fulcrum-mega-stat__value">{tiles.activityThisWeekCount}</div>
		<div class="fulcrum-mega-stat__label">Activity this week</div>
	</button>
</div>
