<script lang="ts">
	import {Notice} from "obsidian";
	import {readProjectListId} from "../conduit/mapping";
	import type {RemindersBridge} from "../conduit/remindersBridge";
	import {daybookConnection} from "../daybook/connection";
	import {markReminderCompleted} from "../daybook/reminderOverlay";
	import {convertReminderToTaskNote, reminderDue} from "../daybook/reminderToTaskNote";
	import {DaybookRemindersClient, type DaybookReminder, type DaybookReminderList} from "../daybook/reminders";
	import {reminderDueFromPicker} from "../fulcrum/reminderContextMenu";
	import type {FulcrumHost} from "../fulcrum/pluginBridge";
	import {normalizeStatusKey} from "../fulcrum/settingsDefaults";
	import {tasksViewSelectedKey} from "../fulcrum/tasks/tasksViewStore";
	import type {IndexedProject} from "../fulcrum/types";
	import TaskInspectorDateField from "./TaskInspectorDateField.svelte";

	/** Properties of the selected Apple Reminder: what Fulcrum Bridge can write, plus read-only extras. */
	export let plugin: FulcrumHost;
	export let reminder: DaybookReminder;
	export let bridge: RemindersBridge | null = null;
	export let onChanged: () => void | Promise<void> = () => {};

	let titleDraft = "";
	let notesDraft = "";
	let dueDate = "";
	let dueTime = "";
	let lastSynced = "";
	let sections: DaybookReminderList["sections"] = [];
	let sectionsFor = "";
	let busy = false;

	const syncKey = (r: DaybookReminder) =>
		[r.uuid, r.title, r.notes ?? "", r.due_date ?? "", r.due_at ?? "", r.section_uuid ?? "", r.list_uuid, r.completed].join("\u0000");

	// Re-fill the fields only when the reminder really changed, not on every refresh (which would eat typing).
	$: if (syncKey(reminder) !== lastSynced) syncDrafts(reminder);
	$: void loadSections(reminder.list_uuid);

	function splitDt(iso: string | null): {date: string; time: string} {
		const s = iso ?? "";
		const m = s.match(/^(\d{4}-\d{2}-\d{2})(?:T(\d{2}:\d{2}))?/);
		return {date: m?.[1] ?? "", time: m?.[2] ?? ""};
	}

	function syncDrafts(r: DaybookReminder): void {
		lastSynced = syncKey(r);
		titleDraft = r.title;
		notesDraft = r.notes ?? "";
		const due = splitDt(reminderDue(r));
		dueDate = due.date;
		dueTime = due.time;
	}

	async function loadSections(listUuid: string): Promise<void> {
		if (sectionsFor === listUuid) return;
		sectionsFor = listUuid;
		const client = DaybookRemindersClient.fromConnection(daybookConnection(plugin.app, plugin.settings));
		try {
			sections = (await client?.lists())?.find((l) => l.uuid === listUuid)?.sections ?? [];
		} catch {
			sections = [];
		}
	}

	async function write(what: string, fn: (b: RemindersBridge) => Promise<void>): Promise<void> {
		if (!bridge) {
			new Notice("Fulcrum Bridge isn't reachable, so Reminders can't be changed from here.");
			return;
		}
		if (busy) return;
		busy = true;
		try {
			await fn(bridge);
			await bridge.mirrorSync?.().catch(() => undefined);
			await onChanged();
		} catch (e) {
			const msg = e instanceof Error ? e.message : String(e);
			new Notice(msg.length < 120 ? msg : `Could not ${what}.`);
		} finally {
			busy = false;
		}
	}

	function saveTitle(): void {
		const t = titleDraft.trim();
		if (!t || t === reminder.title) {
			titleDraft = reminder.title;
			return;
		}
		void write("rename the reminder", (b) => b.editReminder(reminder.uuid, {title: t}));
	}

	function saveNotes(): void {
		if (notesDraft === (reminder.notes ?? "")) return;
		void write("save the notes", (b) => b.editReminder(reminder.uuid, {notes: notesDraft}));
	}

	function saveDue(date: string, time: string): void {
		const d = date.trim();
		const due = d ? reminderDueFromPicker(/^\d{2}:\d{2}$/.test(time.trim()) ? `${d}T${time.trim()}` : d) : null;
		void write("change the due date", (b) => b.editReminder(reminder.uuid, {due}));
	}

	function setDone(done: boolean): void {
		if (done === reminder.completed) return;
		void write("update the reminder", async (b) => {
			if (done) await b.complete(reminder.uuid);
			else await b.reopen(reminder.uuid);
			markReminderCompleted(reminder.uuid, done);
		});
	}

	function onSectionChange(ev: Event): void {
		const v = (ev.currentTarget as HTMLSelectElement).value;
		void write("change the status", (b) => b.setSection!(reminder.uuid, v ? {sectionId: v} : null));
	}

	$: linkedProjects = plugin.vaultIndex
		.getSnapshot()
		.projects.map((p) => ({p, listId: readProjectListId(plugin.app, p, plugin.settings)}))
		.filter((t): t is {p: IndexedProject; listId: string} => !!t.listId);
	$: project = linkedProjects.find((t) => t.listId === reminder.list_uuid)?.p ?? null;

	function onProjectChange(ev: Event): void {
		const listId = (ev.currentTarget as HTMLSelectElement).value;
		if (!listId || listId === reminder.list_uuid) return;
		void write("move the reminder", (b) => b.editReminder(reminder.uuid, {listId}));
	}

	function convert(): void {
		void convertReminderToTaskNote(plugin, reminder, project, bridge)
			.then(async () => {
				tasksViewSelectedKey.set(null);
				await onChanged();
			})
			.catch((e) => new Notice(e instanceof Error ? e.message : "Could not convert the reminder."));
	}

	$: repeatText = reminder.recurrence ? describeRecurrence(reminder.recurrence) : "";
	function describeRecurrence(r: Record<string, unknown>): string {
		const n = Number(r.interval ?? 1);
		const unit = String(r.frequency ?? "").replace(/ly$/, "").replace("dai", "day");
		return n > 1 ? `Every ${n} ${unit}s` : `Every ${unit}`;
	}
</script>

<aside class="fulcrum-tasks-inspector">
	<div class="fulcrum-tasks-inspector__scroll">
		<div class="fulcrum-tasks-inspector__fields">
			<label class="fulcrum-tasks-inspector__field fulcrum-tasks-inspector__field--title">
				<textarea
					class="fulcrum-tasks-inspector__title-input"
					rows="2"
					bind:value={titleDraft}
					on:change={saveTitle}
				></textarea>
			</label>

			<div class="fulcrum-tasks-inspector__section">
				<div class="fulcrum-tasks-inspector__section-head">
					<span class="fulcrum-tasks-inspector__label">Status</span>
					<span class="fulcrum-tasks-inspector__value-hint">Reminder</span>
				</div>
				<div class="fulcrum-tasks-inspector__seg-bar" role="group" aria-label="Reminder status">
					<button
						type="button"
						class="fulcrum-tasks-inspector__seg-btn"
						class:fulcrum-tasks-inspector__seg-btn--active={!reminder.completed}
						aria-pressed={!reminder.completed}
						on:click={() => setDone(false)}
					>Open</button>
					<button
						type="button"
						class="fulcrum-tasks-inspector__seg-btn"
						class:fulcrum-tasks-inspector__seg-btn--active={reminder.completed}
						aria-pressed={reminder.completed}
						on:click={() => setDone(true)}
					>Done</button>
				</div>
			</div>

			{#if sections.length}
				<label class="fulcrum-tasks-inspector__field">
					<span class="fulcrum-tasks-inspector__label">Section</span>
					<select class="dropdown fulcrum-tasks-inspector__input" value={reminder.section_uuid ?? ""} on:change={onSectionChange}>
						<option value="">(no section)</option>
						{#each sections as s (s.uuid)}
							<option value={s.uuid} selected={normalizeStatusKey(s.title) === normalizeStatusKey(reminder.section ?? "")}>{s.title}</option>
						{/each}
					</select>
				</label>
			{/if}

			<label class="fulcrum-tasks-inspector__field">
				<span class="fulcrum-tasks-inspector__label">Project</span>
				<select class="dropdown fulcrum-tasks-inspector__input" value={reminder.list_uuid} on:change={onProjectChange}>
					{#if !project}
						<option value={reminder.list_uuid}>{reminder.list} (no linked project)</option>
					{/if}
					{#each linkedProjects as t (t.listId)}
						<option value={t.listId}>{t.p.name}</option>
					{/each}
				</select>
			</label>

			<TaskInspectorDateField
				label="Due"
				bind:date={dueDate}
				bind:time={dueTime}
				existingIso={reminderDue(reminder) ?? undefined}
				onChange={saveDue}
			/>

			<label class="fulcrum-tasks-inspector__field">
				<span class="fulcrum-tasks-inspector__label">Notes</span>
				<textarea
					class="fulcrum-tasks-inspector__input fulcrum-tasks-inspector__tags-input"
					rows="4"
					placeholder="Add notes…"
					bind:value={notesDraft}
					on:change={saveNotes}
				></textarea>
			</label>

			{#if reminder.tags.length}
				<div class="fulcrum-tasks-inspector__section">
					<span class="fulcrum-tasks-inspector__label">Tags</span>
					<ul class="fulcrum-tasks-inspector__pill-list">
						{#each reminder.tags as tag (tag)}
							<li class="fulcrum-tasks-inspector__pill">#{tag}</li>
						{/each}
					</ul>
				</div>
			{/if}

			{#if repeatText}
				<div class="fulcrum-tasks-inspector__section">
					<span class="fulcrum-tasks-inspector__label">Repeat</span>
					<p class="fulcrum-tasks-inspector__recurrence-summary">{repeatText} (edit in Reminders)</p>
				</div>
			{/if}

			{#if reminder.priority || reminder.flagged}
				<div class="fulcrum-tasks-inspector__section">
					<span class="fulcrum-tasks-inspector__label">Priority</span>
					<p class="fulcrum-tasks-inspector__recurrence-summary">
						{[reminder.priority, reminder.flagged ? "flagged" : ""].filter(Boolean).join(", ")} (edit in Reminders)
					</p>
				</div>
			{/if}

			<div class="fulcrum-tasks-inspector__action-row">
				<button type="button" class="fulcrum-tasks-inspector__link-btn" on:click={() => window.open(reminder.reminders_url)}>Open in Reminders</button>
				<button type="button" class="fulcrum-tasks-inspector__link-btn" on:click={convert}>Convert to task note</button>
			</div>
		</div>
	</div>
</aside>
