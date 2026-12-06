<script lang="ts">
	import type {AtomicNoteRow} from "../fulcrum/types";
	import {formatShortMonthDayFromMs} from "../fulcrum/utils/dates";
	import {sortMsForAtomicNote} from "../fulcrum/utils/projectActivity";

	export let note: AtomicNoteRow;
	export let onOpen: (path: string) => void;

	$: title = note.entryTitle;
	$: whenLine = formatShortMonthDayFromMs(sortMsForAtomicNote(note));

	function activate(): void {
		onOpen(note.file.path);
	}

	function onKeydown(ev: KeyboardEvent): void {
		if (ev.key !== "Enter" && ev.key !== " ") return;
		ev.preventDefault();
		activate();
	}
</script>

<!-- Reuses NextUpMeetingCard's card chrome (icon + title + "when" line) — same generic small-card shape. -->
<div
	role="button"
	tabindex="0"
	class="fulcrum-next-up-meeting-card"
	on:click={activate}
	on:keydown={onKeydown}
>
	<div class="fulcrum-next-up-meeting-card__icon" aria-hidden="true">
		<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
			<path d="M14.5 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7.5L14.5 2z"/>
			<polyline points="14 2 14 8 20 8"/>
			<line x1="16" x2="8" y1="13" y2="13"/>
			<line x1="16" x2="8" y1="17" y2="17"/>
			<line x1="10" x2="8" y1="9" y2="9"/>
		</svg>
	</div>
	<div class="fulcrum-next-up-meeting-card__body">
		<div class="fulcrum-next-up-meeting-card__title">{title}</div>
		{#if whenLine}
			<div class="fulcrum-next-up-meeting-card__when">{whenLine}</div>
		{/if}
	</div>
</div>
