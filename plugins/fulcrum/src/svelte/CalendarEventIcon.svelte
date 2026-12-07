<script lang="ts">
	import {setIcon} from "obsidian";
	import type {CalendarEvent} from "../fulcrum/utils/calendarEvents";

	export let event: CalendarEvent;

	/** Task note = file-check, inline checklist = list-todo, reminder = list-todo (blue). */
	function iconFor(e: CalendarEvent): string {
		if (e.kind === "reminder") return "list-todo";
		if (e.kind === "task") return e.task?.source === "inline" ? "list-todo" : "file-check";
		if (e.kind === "logged") return "check";
		if (e.kind === "planned" || e.kind === "planner") return "clock";
		if (e.kind === "note") return "file-text";
		return "calendar";
	}

	function render(node: HTMLElement, name: string) {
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

	$: name = iconFor(event);
	$: tone =
		event.kind === "reminder"
			? "reminder"
			: event.kind === "task" && event.task?.source !== "inline"
				? "note"
				: "";
</script>

<span
	class="fulcrum-calendar-kind-icon"
	class:fulcrum-calendar-kind-icon--reminder={tone === "reminder"}
	class:fulcrum-calendar-kind-icon--note={tone === "note"}
	use:render={name}
	aria-hidden="true"
></span>
