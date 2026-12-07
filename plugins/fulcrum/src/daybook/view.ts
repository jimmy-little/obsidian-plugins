import {readDaybookToken} from "./daybookAuth";
import {ItemView, Notice, Platform, WorkspaceLeaf} from "obsidian";
import type FulcrumPlugin from "../main";
import {VIEW_DAYBOOK_TIMELINE} from "../fulcrum/constants";
import {daybookCalAvailable, daybookCalEvents, DaybookCalendarBridgeError} from "./calendarBridge";
import {DaybookClient, DaybookConfigError, DaybookRequestError} from "./client";
import {matchMeetingNotes} from "./meetingMatch";
import type {DaybookMeetingCard, DaybookRangeQuery, DaybookTimelineItem} from "./types";
import {findMeetingNotes} from "./vaultMeetingNotes";

function todayLocalIso(): string {
	const d = new Date();
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function daysAgoLocalIso(days: number): string {
	const d = new Date();
	d.setDate(d.getDate() - days);
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

const KIND_ICON: Record<string, string> = {
	checkin: "map-pin",
	trip: "car",
	workout: "dumbbell",
	meal: "utensils",
	drink: "coffee",
	fillup: "fuel",
	medication: "pill",
	event: "timer",
	media: "film",
	note: "sticky-note",
	entry: "inbox",
	task: "check-square",
	tally: "check-circle",
};

/**
 * Phase 3 of docs/notes/unified-timeline-design.md (Daybook repo): a read-only pane over
 * GET /v1/timeline/range, plus a client-side calendar-event / meeting-note merge (temporary — once
 * the server's `vault_items` phase lands, that merge moves server-side into the `timeline` view, per
 * the design doc).
 *
 * Deliberately NOT a Svelte view (unlike most of Fulcrum's panes) and does not implement
 * `FulcrumHost` — it only needs `plugin.app` and `plugin.settings`, so it stays a narrow, easily
 * removable module rather than reaching into the rest of Fulcrum's view machinery.
 *
 * Per-kind card rendering (matching docs/notes/cards-design.md exactly, the way the phone app does)
 * is NOT built here — this renders one generic row shape for every kind (time, icon, title,
 * subtitle, running/has-note badges). Getting the real data flow working (fetch, filter, paginate,
 * merge meetings) was the point of this pass; bespoke per-kind cards are a follow-up, not a
 * foundational piece, and are flagged here rather than half-built.
 */
export class DaybookTimelineView extends ItemView {
	private readonly plugin: FulcrumPlugin;
	private items: DaybookTimelineItem[] = [];
	private nextCursor: string | null = null;
	private loading = false;
	private error: string | null = null;
	private filters: DaybookRangeQuery = {
		from: daysAgoLocalIso(30),
		to: todayLocalIso(),
		order: "desc",
		limit: 50,
	};
	private listEl: HTMLElement | null = null;
	private statusEl: HTMLElement | null = null;
	private loadMoreBtn: HTMLButtonElement | null = null;

	constructor(leaf: WorkspaceLeaf, plugin: FulcrumPlugin) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return VIEW_DAYBOOK_TIMELINE;
	}

	getDisplayText(): string {
		return "Daybook timeline";
	}

	getIcon(): string {
		return "list";
	}

	private client(): DaybookClient {
		return new DaybookClient({
			serverUrl: this.plugin.settings.daybookServerUrl,
			token: readDaybookToken(this.plugin.app, this.plugin.settings),
		});
	}

	async onOpen(): Promise<void> {
		this.renderShell();
		if (this.plugin.settings.daybookEnabled) await this.refresh();
	}

	async onClose(): Promise<void> {
		this.contentEl.empty();
	}

	private renderShell(): void {
		const root = this.contentEl;
		root.empty();
		root.addClass("daybook-timeline-view");

		root.createEl("h3", {text: "Daybook timeline"});

		if (!this.plugin.settings.daybookEnabled) {
			root.createEl("p", {
				text: "Disabled. Turn it on in Settings → Daybook, set the server URL and token, then reopen this pane.",
				cls: "fulcrum-muted",
			});
			return;
		}

		const filterBar = root.createDiv({cls: "daybook-timeline-filters"});
		const fromInput = filterBar.createEl("input", {type: "date", value: this.filters.from ?? ""});
		filterBar.createSpan({text: " – "});
		const toInput = filterBar.createEl("input", {type: "date", value: this.filters.to ?? ""});
		const kindInput = filterBar.createEl("input", {type: "text", placeholder: "kind (comma-separated)"});
		const projectInput = filterBar.createEl("input", {type: "text", placeholder: "project"});
		const tagInput = filterBar.createEl("input", {type: "text", placeholder: "tag"});
		const qInput = filterBar.createEl("input", {type: "text", placeholder: "search"});
		const applyBtn = filterBar.createEl("button", {text: "Apply"});
		applyBtn.addEventListener("click", () => {
			this.filters = {
				...this.filters,
				from: fromInput.value || undefined,
				to: toInput.value || undefined,
				kind: kindInput.value.trim() || undefined,
				project: projectInput.value.trim() || undefined,
				tag: tagInput.value.trim() || undefined,
				q: qInput.value.trim() || undefined,
			};
			void this.refresh();
		});
		const refreshBtn = filterBar.createEl("button", {text: "Refresh"});
		refreshBtn.addEventListener("click", () => void this.refresh());

		// Saved filter "lenses" (design doc: e.g. a device defaulting to domain=work) are a stub —
		// not built in this pass. Flagged plainly rather than a half-working picker.
		root.createEl("p", {
			text: "Saved filter lenses aren't built yet — set filters above each time.",
			cls: "fulcrum-muted daybook-timeline-stub-note",
		});

		this.statusEl = root.createEl("p", {cls: "fulcrum-muted"});
		this.listEl = root.createDiv({cls: "daybook-timeline-list"});
		this.loadMoreBtn = root.createEl("button", {text: "Load more"});
		this.loadMoreBtn.style.display = "none";
		this.loadMoreBtn.addEventListener("click", () => void this.loadMore());

		this.renderMeetingsSection(root);
	}

	private renderMeetingsSection(root: HTMLElement): void {
		const section = root.createEl("details", {cls: "daybook-timeline-meetings"});
		section.createEl("summary", {text: "Meetings (calendar + vault notes, read locally)"});
		const body = section.createDiv();
		body.createEl("p", {
			text: "Calendar events never leave this computer. Matches a meeting note to an event by " +
				"content_id (a hash of the note's own filename), falling back to title + same day. This " +
				"merge is temporary client-side logic — it moves server-side once Daybook's vault_items " +
				"phase lands.",
			cls: "fulcrum-muted",
		});
		if (!Platform.isDesktopApp) {
			body.createEl("p", {text: "Desktop only.", cls: "fulcrum-muted"});
			return;
		}
		const btn = body.createEl("button", {text: "Load meetings for this range"});
		const resultsEl = body.createDiv({cls: "daybook-meetings-results"});
		btn.addEventListener("click", () => void this.loadMeetings(resultsEl, btn));
	}

	private async loadMeetings(resultsEl: HTMLDivElement, btn: HTMLButtonElement): Promise<void> {
		btn.setAttribute("disabled", "true");
		resultsEl.empty();
		resultsEl.createEl("p", {text: "Loading…", cls: "fulcrum-muted"});
		try {
			if (!daybookCalAvailable(this.plugin)) {
				throw new DaybookCalendarBridgeError(
					"daybook-cal isn't installed in this vault. See Settings → Daybook → Calendar bridge.",
				);
			}
			const [calResult, notes] = await Promise.all([
				daybookCalEvents(this.plugin, {from: this.filters.from, to: this.filters.to}),
				Promise.resolve(findMeetingNotes(this.plugin.app)),
			]);
			const cards = matchMeetingNotes(calResult.events, notes);
			resultsEl.empty();
			if (cards.length === 0) {
				resultsEl.createEl("p", {text: "No calendar events or meeting notes in this range.", cls: "fulcrum-muted"});
			}
			for (const card of cards.sort((a, b) => {
				const ta = a.event ? Date.parse(a.event.occurrence) : a.note?.startTime ? Date.parse(a.note.startTime) : 0;
				const tb = b.event ? Date.parse(b.event.occurrence) : b.note?.startTime ? Date.parse(b.note.startTime) : 0;
				return ta - tb;
			})) {
				resultsEl.appendChild(this.renderMeetingCard(card));
			}
		} catch (err) {
			resultsEl.empty();
			resultsEl.createEl("p", {
				text: err instanceof Error ? err.message : String(err),
				cls: "fulcrum-muted daybook-timeline-error",
			});
		} finally {
			btn.removeAttribute("disabled");
		}
	}

	private renderMeetingCard(card: DaybookMeetingCard): HTMLElement {
		const row = createDiv({cls: "daybook-meeting-card"});
		const title = card.event?.title ?? card.note?.title ?? "(untitled)";
		const when = card.event ? new Date(card.event.start).toLocaleString() : card.note?.startTime ? new Date(card.note.startTime).toLocaleString() : "";
		row.createEl("strong", {text: title});
		row.createSpan({text: `  ${when}`, cls: "fulcrum-muted"});
		const statusText =
			card.matchReason === "content_id" || card.matchReason === "title_and_date"
				? "linked note"
				: card.matchReason === "unmatched_event"
					? "no note yet"
					: "no calendar event";
		row.createEl("div", {text: statusText, cls: "fulcrum-muted"});
		if (card.note) {
			const link = row.createEl("a", {text: card.note.path});
			link.addEventListener("click", (ev) => {
				ev.preventDefault();
				void this.plugin.app.workspace.openLinkText(card.note!.path, "", false);
			});
		}
		return row;
	}

	private async refresh(): Promise<void> {
		this.items = [];
		this.nextCursor = null;
		await this.loadPage();
	}

	private async loadMore(): Promise<void> {
		if (!this.nextCursor) return;
		await this.loadPage();
	}

	private async loadPage(): Promise<void> {
		if (this.loading || !this.statusEl || !this.listEl || !this.loadMoreBtn) return;
		this.loading = true;
		this.error = null;
		this.statusEl.setText("Loading…");
		try {
			const page = await this.client().fetchRange({...this.filters, cursor: this.nextCursor ?? undefined});
			this.items = this.nextCursor ? [...this.items, ...page.items] : page.items;
			this.nextCursor = page.next_cursor;
			this.renderItems();
			this.statusEl.setText(`${this.items.length} item${this.items.length === 1 ? "" : "s"}`);
			this.loadMoreBtn.style.display = this.nextCursor ? "" : "none";
		} catch (err) {
			const message =
				err instanceof DaybookConfigError || err instanceof DaybookRequestError || err instanceof Error
					? err.message
					: String(err);
			this.statusEl.setText(message);
			new Notice(`Daybook: ${message}`);
		} finally {
			this.loading = false;
		}
	}

	private renderItems(): void {
		if (!this.listEl) return;
		this.listEl.empty();
		for (const item of this.items) {
			this.listEl.appendChild(this.renderItemRow(item));
		}
	}

	private renderItemRow(item: DaybookTimelineItem): HTMLElement {
		const row = createDiv({cls: "daybook-timeline-row"});
		const time = row.createSpan({cls: "daybook-timeline-row__time"});
		time.setText(new Date(item.ts).toLocaleString(undefined, {month: "short", day: "numeric", hour: "numeric", minute: "2-digit"}));
		const icon = row.createSpan({cls: "daybook-timeline-row__kind"});
		icon.setText(`[${item.kind}]`);
		icon.setAttribute("data-icon", KIND_ICON[item.kind] ?? "circle");
		const title = row.createSpan({cls: "daybook-timeline-row__title"});
		title.setText(item.title ?? "(untitled)");
		if (item.subtitle) row.createSpan({cls: "fulcrum-muted", text: ` — ${item.subtitle}`});
		if (item.running) row.createSpan({cls: "daybook-timeline-row__badge", text: " ● running"});
		if (item.has_note) {
			const path = (item.detail.path ?? item.detail.note_path) as string | undefined;
			if (path) {
				const link = row.createEl("a", {text: " open note", cls: "daybook-timeline-row__note-link"});
				link.addEventListener("click", (ev) => {
					ev.preventDefault();
					void this.plugin.app.workspace.openLinkText(path, "", false);
				});
			}
		}
		return row;
	}
}
