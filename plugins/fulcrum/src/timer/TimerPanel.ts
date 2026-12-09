/**
 * The sidebar timer panel (Daybook mode):
 * - the running timer: name, project, clock, Stop, editable start;
 * - Start on the open note, or on anything via the picker;
 * - the entries of one target (the running one, else the open note, else a recent one you click), each
 *   editable or deletable, plus Add entry, for notes, tasknotes and reminders alike;
 * - recent targets for one-click restarts.
 * Starting is always deliberate: moving between notes never starts or stops anything.
 */
import {continuedLabel} from "./continueLabel";
import {MarkdownView, setIcon, TFile} from "obsidian";
import type {FulcrumHost} from "../fulcrum/pluginBridge";
import {timerRevision} from "../fulcrum/stores";
import {isReminderTimerKey, reminderUuidFromKey} from "./daybookTimeStore";
import {StartTimerModal} from "./StartTimerModal";
import {TimerEntryModal} from "./TimerEntryModal";
import type {TimerControl} from "./timerControl";
import type {TimeEntry} from "./types";

const ENTRIES_SHOWN = 8;

export class TimerPanel {
	private root: HTMLElement | null = null;
	private elapsedEl: HTMLElement | null = null;
	private tick: number | undefined;
	private cleanups: Array<() => void> = [];
	/** A target picked from Recent to see its entries; cleared when a timer starts. */
	private picked: string | null = null;
	private showAll = false;

	constructor(
		private readonly host: FulcrumHost,
		private readonly control: TimerControl,
	) {}

	mount(container: HTMLElement): void {
		this.unmount();
		container.addClass("fulcrum-timer-panel-host");
		this.cleanups.push(() => container.removeClass("fulcrum-timer-panel-host"));
		this.root = container.createDiv({cls: "fulcrum-timer-panel"});
		this.render();
		const unsub = timerRevision.subscribe(() => this.render());
		const ws = this.host.app.workspace;
		const onLeaf = ws.on("active-leaf-change", () => this.render());
		const onFile = ws.on("file-open", () => {
			this.picked = null;
			this.render();
		});
		this.cleanups.push(unsub, () => ws.offref(onLeaf), () => ws.offref(onFile));
		this.tick = window.setInterval(() => this.updateElapsed(), 1000);
	}

	unmount(): void {
		for (const c of this.cleanups) c();
		this.cleanups = [];
		window.clearInterval(this.tick);
		this.root?.remove();
		this.root = null;
	}

	private render(): void {
		const root = this.root;
		if (!root) return;
		root.empty();
		this.elapsedEl = null;
		const current = this.control.current();
		const note = this.activeNote();

		this.renderRunning(root, current);
		this.renderStart(root, current?.key ?? null, note);
		const focus = this.picked ?? current?.key ?? note?.path ?? null;
		if (focus) this.renderEntries(root, focus);
		this.renderRecent(root, focus);
	}

	// ── Running ──────────────────────────────────────────────────────────────

	private renderRunning(root: HTMLElement, current: ReturnType<TimerControl["current"]>): void {
		const card = root.createDiv({cls: "fulcrum-accent-left-card fulcrum-timer-panel__card"});
		if (!current) {
			card.addClass("is-idle");
			setIcon(card.createSpan({cls: "fulcrum-timer-panel__idle-icon"}), "timer-off");
			card.createSpan({cls: "fulcrum-timer-panel__idle", text: "No timer running"});
			return;
		}
		card.addClass("is-running");
		this.accent(card, current.key);

		const top = card.createDiv({cls: "fulcrum-timer-panel__card-top"});
		const text = top.createDiv({cls: "fulcrum-timer-panel__card-text"});
		this.projectLink(text, current.key);
		const name = text.createEl("a", {cls: "fulcrum-timer-panel__name", text: this.name(current.key, current.entry)});
		this.kindIcon(name, current.key);
		name.addEventListener("click", (ev) => {
			ev.preventDefault();
			this.openTarget(current.key);
		});
		// The entry's own label (e.g. the task or reminder being worked on), when it adds to the target's name.
		const label = current.entry.label?.trim();
		if (label && label !== name.textContent?.trim()) {
			text.createDiv({cls: "fulcrum-timer-panel__label", text: label, attr: {title: label}});
		}
		const stop = top.createEl("button", {cls: "fulcrum-timer-panel__stop", attr: {"aria-label": "Stop timer"}});
		setIcon(stop, "square");
		stop.addEventListener("click", () => this.control.stop(current.key));

		const clock = card.createDiv({cls: "fulcrum-timer-panel__clock-row"});
		this.elapsedEl = clock.createDiv({cls: "fulcrum-timer-panel__elapsed"});
		this.updateElapsed();
		const adj = clock.createDiv({cls: "fulcrum-timer-panel__adjust"});
		const step = Math.max(1, Number(this.host.settings.timer.timeAdjustMinutes) || 5);
		const nudge = (label: string, mins: number, title: string) => {
			const b = adj.createEl("button", {cls: "fulcrum-timer-panel__nudge", text: label, attr: {"aria-label": title}});
			b.addEventListener("click", () =>
				this.control.setStart(current.key, current.entry.id, current.entry.startTime! + mins * 60_000),
			);
		};
		nudge(`−${step}`, -step, `Started ${step} minutes earlier`);
		const time = adj.createEl("input", {cls: "fulcrum-timer-panel__start-input", attr: {type: "time", "aria-label": "Start time"}});
		time.value = hhmm(current.entry.startTime!);
		time.addEventListener("change", () => {
			const [h, m] = time.value.split(":").map(Number);
			if (!Number.isFinite(h) || !Number.isFinite(m)) return;
			const d = new Date(current.entry.startTime!);
			d.setHours(h!, m!, 0, 0);
			this.control.setStart(current.key, current.entry.id, d.getTime());
		});
		nudge(`+${step}`, step, `Started ${step} minutes later`);
	}

	// ── Start ────────────────────────────────────────────────────────────────

	private renderStart(root: HTMLElement, runningKey: string | null, note: TFile | null): void {
		const list = root.createDiv({cls: "fulcrum-timer-panel__actions"});
		if (note && note.path !== runningKey) {
			const name = this.name(note.path);
			this.actionRow(list, "play", `Start on ${name}`, () => {
				this.picked = null;
				this.control.start({key: note.path, label: name});
			}).addClass("is-primary");
		}
		this.actionRow(list, "search", "Start timer on…", () => {
			this.picked = null;
			const h = this.host;
			new StartTimerModal({app: h.app, settings: h.settings, vaultIndex: h.vaultIndex, timer: h.timer}, this.control).open();
		});
	}

	// ── Entries of one target ────────────────────────────────────────────────

	private renderEntries(root: HTMLElement, key: string): void {
		const entries = this.control.entries(key).filter((e) => e.startTime != null);
		const sec = root.createDiv({cls: "fulcrum-timer-panel__section"});
		const head = sec.createDiv({cls: "fulcrum-timer-panel__heading"});
		head.createEl("h3", {cls: "fulcrum-timer-panel__title", text: "Entries"});
		const name = this.name(key, entries[0]);
		head.createSpan({cls: "fulcrum-timer-panel__heading-target", text: name});

		const total = entries.reduce((sum, e) => sum + durationOf(e), 0);
		const today = entries.filter((e) => sameDay(e.startTime!, Date.now())).reduce((sum, e) => sum + durationOf(e), 0);
		if (entries.length) {
			sec.createDiv({
				cls: "fulcrum-timer-panel__totals",
				text: `Today ${short(today)} · ${entries.length} ${entries.length === 1 ? "entry" : "entries"}, ${short(total)}`,
			});
		}

		const list = sec.createDiv({cls: "fulcrum-timer-panel__entries"});
		const shown = this.showAll ? entries : entries.slice(0, ENTRIES_SHOWN);
		for (const e of shown) {
			const row = list.createDiv({
				cls: "fulcrum-accent-left-card fulcrum-timer-panel__entry",
				attr: {role: "button", tabindex: "0", "aria-label": "Edit entry"},
			});
			this.accent(row, key);
			if (e.endTime == null) row.addClass("is-running");
			const main = row.createDiv({cls: "fulcrum-timer-panel__entry-main"});
			main.createDiv({cls: "fulcrum-timer-panel__entry-label", text: e.label || name});
			main.createDiv({cls: "fulcrum-timer-panel__entry-when", text: whenText(e)});
			row.createDiv({cls: "fulcrum-timer-panel__entry-dur", text: e.endTime == null ? "running" : short(durationOf(e))});
			if (e.endTime != null) {
				const play = row.createEl("button", {
					cls: "fulcrum-timer-panel__play",
					attr: {"aria-label": "Continue this timer", title: "Continue (starts a new entry)"},
				});
				setIcon(play, "play");
				play.addEventListener("click", (ev) => {
					ev.stopPropagation();
					this.picked = null;
					this.control.start({key, label: continuedLabel(e.label || name)});
				});
				play.addEventListener("keydown", (ev) => ev.stopPropagation());
			}
			const edit = () => new TimerEntryModal(this.host.app, this.control, key, name, e).open();
			row.addEventListener("click", edit);
			row.addEventListener("keydown", (ev) => {
				if (ev.key === "Enter" || ev.key === " ") {
					ev.preventDefault();
					edit();
				}
			});
		}
		if (!entries.length) list.createDiv({cls: "fulcrum-timer-panel__empty", text: "No time tracked yet."});

		const foot = sec.createDiv({cls: "fulcrum-timer-panel__entries-foot"});
		const add = foot.createEl("button", {cls: "fulcrum-timer-panel__link-btn", text: "+ Add entry"});
		add.addEventListener("click", () => new TimerEntryModal(this.host.app, this.control, key, name, null).open());
		if (entries.length > ENTRIES_SHOWN) {
			const more = foot.createEl("button", {
				cls: "fulcrum-timer-panel__link-btn",
				text: this.showAll ? "Show fewer" : `Show all ${entries.length}`,
			});
			more.addEventListener("click", () => {
				this.showAll = !this.showAll;
				this.render();
			});
		}
	}

	// ── Recent ───────────────────────────────────────────────────────────────

	private renderRecent(root: HTMLElement, focus: string | null): void {
		const recent = this.control.recent(8);
		if (!recent.length) return;
		const sec = root.createDiv({cls: "fulcrum-timer-panel__section"});
		sec.createDiv({cls: "fulcrum-timer-panel__heading"}).createEl("h3", {cls: "fulcrum-timer-panel__title", text: "Recent"});
		for (const r of recent) {
			const name = this.name(r.key, {label: r.label});
			const row = sec.createDiv({cls: "fulcrum-accent-left-card fulcrum-timer-panel__recent-row", attr: {title: "Show entries"}});
			if (r.key === focus) row.addClass("is-focused");
			this.accent(row, r.key);
			const play = row.createEl("button", {cls: "fulcrum-timer-panel__play", attr: {"aria-label": `Start timer on ${name}`}});
			setIcon(play, "play");
			play.addEventListener("click", (ev) => {
				ev.stopPropagation();
				this.picked = null;
				this.control.start({key: r.key, label: r.label || name});
			});
			const text = row.createDiv({cls: "fulcrum-timer-panel__recent-text"});
			const title = text.createDiv({cls: "fulcrum-timer-panel__recent-name", text: name});
			this.kindIcon(title, r.key);
			const project = this.projectName(r.key);
			text.createDiv({cls: "fulcrum-timer-panel__recent-meta", text: [project, ago(r.lastStart)].filter(Boolean).join(" · ")});
			row.addEventListener("click", () => {
				this.picked = r.key;
				this.showAll = false;
				this.render();
			});
		}
	}

	// ── Helpers ──────────────────────────────────────────────────────────────

	private actionRow(parent: HTMLElement, icon: string, text: string, onClick: () => void): HTMLElement {
		const row = parent.createEl("button", {cls: "fulcrum-timer-panel__action"});
		setIcon(row.createSpan({cls: "fulcrum-timer-panel__action-icon"}), icon);
		row.createSpan({cls: "fulcrum-timer-panel__action-text", text});
		row.addEventListener("click", onClick);
		return row;
	}

	private name(key: string, entry?: {label?: string} | null): string {
		return this.host.timer.timerTargetName(key, entry);
	}

	private kindIcon(el: HTMLElement, key: string): void {
		if (!isReminderTimerKey(key)) return;
		const icon = el.createSpan({cls: "fulcrum-timer-panel__bell", attr: {"aria-label": "Apple Reminder"}});
		setIcon(icon, "bell");
		el.prepend(icon);
	}

	private updateElapsed(): void {
		const current = this.control.current();
		if (!this.elapsedEl || !current) return;
		this.elapsedEl.setText(this.host.timer.formatTimeForTimerDisplay(Date.now() - (current.entry.startTime ?? Date.now())));
	}

	private project(key: string): {path: string; name: string; color: string | null} | null {
		const path = this.host.timer.projectPathForKey(key);
		if (!path || path === key) return null;
		const p = this.host.vaultIndex.resolveProjectByPath(path);
		return {path, name: p?.name ?? path.split("/").pop()?.replace(/\.md$/i, "") ?? path, color: this.host.timer.projectAccentCss(path)};
	}

	private projectName(key: string): string | null {
		return this.project(key)?.name ?? null;
	}

	/** Fulcrum's project accent: the stripe and highlights take the project's color. */
	private accent(el: HTMLElement, key: string): void {
		const p = this.project(key);
		// A project note timed directly is its own project: color it too.
		const color = p?.color ?? this.host.timer.projectAccentCss(key) ?? "var(--interactive-accent)";
		el.style.setProperty("--fulcrum-timer-accent", color);
		el.style.setProperty("--fulcrum-accent-stripe", color);
	}

	private projectLink(parent: HTMLElement, key: string): void {
		const p = this.project(key);
		if (!p) return;
		const chip = parent.createEl("a", {cls: "fulcrum-timer-panel__project", text: p.name});
		chip.addEventListener("click", (ev) => {
			ev.preventDefault();
			void this.host.openProjectSummary(p.path);
		});
	}

	/** The note in the active editor, else the most recently active one (the panel itself takes focus). */
	private activeNote(): TFile | null {
		const ws = this.host.app.workspace;
		const view = ws.getActiveViewOfType(MarkdownView);
		const file = view?.file ?? ws.getActiveFile();
		return file instanceof TFile && file.extension === "md" ? file : null;
	}

	private openTarget(key: string): void {
		const uuid = reminderUuidFromKey(key);
		if (uuid) window.open(`x-apple-reminderkit://REMCDReminder/${uuid}`);
		else void this.host.app.workspace.openLinkText(key, "", false);
	}
}

const durationOf = (e: TimeEntry) => (e.startTime == null ? 0 : (e.endTime ?? Date.now()) - e.startTime);

const sameDay = (a: number, b: number) => new Date(a).toDateString() === new Date(b).toDateString();

const hhmm = (ms: number) => {
	const d = new Date(ms);
	return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

const clock = (ms: number) => new Date(ms).toLocaleTimeString([], {hour: "numeric", minute: "2-digit"});

function whenText(e: TimeEntry): string {
	const start = e.startTime!;
	const day = sameDay(start, Date.now())
		? "Today"
		: new Date(start).toLocaleDateString([], {weekday: "short", month: "short", day: "numeric"});
	return `${day} · ${clock(start)} – ${e.endTime == null ? "now" : clock(e.endTime)}`;
}

/** 1h 05m, 12m, 40s. */
function short(ms: number): string {
	const s = Math.max(0, Math.round(ms / 1000));
	if (s < 60) return `${s}s`;
	const m = Math.floor(s / 60);
	if (m < 60) return `${m}m`;
	return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

function ago(ms: number): string {
	const min = Math.round((Date.now() - ms) / 60_000);
	if (min < 60) return `${Math.max(1, min)}m ago`;
	const h = Math.round(min / 60);
	if (h < 24) return `${h}h ago`;
	const d = Math.round(h / 24);
	return d === 1 ? "yesterday" : `${d}d ago`;
}
