/**
 * The sidebar timer panel (Daybook mode): the running timer with Stop and start-time adjustment, a
 * Start button for the open note, a picker for anything else, and recent targets for one-click restarts.
 * Starting is always deliberate: moving between notes never starts or stops anything.
 */
import {MarkdownView, setIcon, TFile} from "obsidian";
import type {FulcrumHost} from "../fulcrum/pluginBridge";
import {timerRevision} from "../fulcrum/stores";
import {isReminderTimerKey, reminderUuidFromKey} from "./daybookTimeStore";
import {StartTimerModal} from "./StartTimerModal";
import type {TimerControl} from "./timerControl";

export class TimerPanel {
	private root: HTMLElement | null = null;
	private elapsedEl: HTMLElement | null = null;
	private tick: number | undefined;
	private cleanups: Array<() => void> = [];

	constructor(
		private readonly host: FulcrumHost,
		private readonly control: TimerControl,
	) {}

	mount(container: HTMLElement): void {
		this.unmount();
		this.root = container.createDiv({cls: "fulcrum-timer-panel"});
		this.render();
		const unsub = timerRevision.subscribe(() => this.render());
		const ws = this.host.app.workspace;
		const onLeaf = ws.on("active-leaf-change", () => this.render());
		const onFile = ws.on("file-open", () => this.render());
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
		const timer = this.host.timer;
		const current = this.control.current();

		// ── Running ──
		const run = root.createDiv({cls: "fulcrum-timer-panel__running"});
		if (current) {
			run.addClass("is-running");
			const head = run.createDiv({cls: "fulcrum-timer-panel__target"});
			setIcon(head.createSpan({cls: "fulcrum-timer-panel__kind"}), isReminderTimerKey(current.key) ? "bell" : "file-text");
			const name = head.createEl("a", {cls: "fulcrum-timer-panel__name", text: timer.timerTargetName(current.key, current.entry)});
			name.addEventListener("click", (ev) => {
				ev.preventDefault();
				this.openTarget(current.key);
			});
			this.projectChip(run, current.key);

			const row = run.createDiv({cls: "fulcrum-timer-panel__clock-row"});
			this.elapsedEl = row.createDiv({cls: "fulcrum-timer-panel__elapsed"});
			this.updateElapsed();
			const stop = row.createEl("button", {cls: "mod-warning fulcrum-timer-panel__stop", attr: {"aria-label": "Stop timer"}});
			setIcon(stop.createSpan(), "square");
			stop.createSpan({text: "Stop"});
			stop.addEventListener("click", () => this.control.stop(current.key));

			const adj = run.createDiv({cls: "fulcrum-timer-panel__adjust"});
			adj.createSpan({cls: "fulcrum-timer-panel__started", text: "Started"});
			const time = adj.createEl("input", {cls: "fulcrum-timer-panel__start-input", attr: {type: "time", "aria-label": "Start time"}});
			time.value = hhmm(current.entry.startTime!);
			time.addEventListener("change", () => {
				const [h, m] = time.value.split(":").map(Number);
				if (!Number.isFinite(h) || !Number.isFinite(m)) return;
				const d = new Date(current.entry.startTime!);
				d.setHours(h!, m!, 0, 0);
				this.control.setStart(current.key, current.entry.id, d.getTime());
			});
			const step = Math.max(1, Number(this.host.settings.timer.timeAdjustMinutes) || 5);
			for (const [label, mins] of [[`−${step}`, -step], [`+${step}`, step]] as const) {
				const b = adj.createEl("button", {cls: "fulcrum-timer-panel__nudge", text: label, attr: {"aria-label": `${mins < 0 ? "Started" : "Start"} ${Math.abs(mins)} minutes ${mins < 0 ? "earlier" : "later"}`}});
				b.addEventListener("click", () => this.control.setStart(current.key, current.entry.id, current.entry.startTime! + mins * 60_000));
			}
		} else {
			run.createDiv({cls: "fulcrum-timer-panel__idle", text: "No timer running"});
		}

		// ── Start ──
		const start = root.createDiv({cls: "fulcrum-timer-panel__start"});
		const file = this.activeNote();
		if (file && file.path !== current?.key) {
			const b = start.createEl("button", {cls: "mod-cta fulcrum-timer-panel__start-here"});
			setIcon(b.createSpan(), "play");
			b.createSpan({text: `Start on ${timer.timerTargetName(file.path)}`});
			b.addEventListener("click", () =>
				this.control.start({key: file.path, label: timer.timerTargetName(file.path)}),
			);
		}
		const pick = start.createEl("button", {cls: "fulcrum-timer-panel__pick"});
		setIcon(pick.createSpan(), "search");
		pick.createSpan({text: "Start timer on…"});
		pick.addEventListener("click", () => new StartTimerModal(this.host, this.control).open());

		// ── Recent ──
		const recent = this.control.recent(8);
		if (recent.length) {
			const sec = root.createDiv({cls: "fulcrum-timer-panel__recent"});
			sec.createDiv({cls: "fulcrum-timer-panel__heading", text: "Recent"});
			for (const r of recent) {
				const item = sec.createDiv({cls: "fulcrum-timer-panel__recent-row"});
				const play = item.createEl("button", {cls: "clickable-icon", attr: {"aria-label": `Start timer on ${r.label}`}});
				setIcon(play, "play");
				const name = timer.timerTargetName(r.key, {label: r.label});
				play.addEventListener("click", () =>
					this.control.start({key: r.key, label: r.label || name}),
				);
				const text = item.createDiv({cls: "fulcrum-timer-panel__recent-text"});
				const link = text.createEl("a", {cls: "fulcrum-timer-panel__recent-name", text: name});
				link.addEventListener("click", (ev) => {
					ev.preventDefault();
					this.openTarget(r.key);
				});
				const project = this.projectName(r.key);
				text.createDiv({cls: "fulcrum-timer-panel__recent-meta", text: [project, ago(r.lastStart)].filter(Boolean).join(" · ")});
			}
		}
	}

	private updateElapsed(): void {
		const current = this.control.current();
		if (!this.elapsedEl || !current) return;
		this.elapsedEl.setText(this.host.timer.formatTimeForTimerDisplay(Date.now() - (current.entry.startTime ?? Date.now())));
	}

	private projectName(key: string): string | null {
		const path = this.host.timer.projectPathForKey(key);
		if (!path || path === key) return null;
		return this.host.vaultIndex.resolveProjectByPath(path)?.name ?? path.split("/").pop()?.replace(/\.md$/i, "") ?? null;
	}

	private projectChip(parent: HTMLElement, key: string): void {
		const path = this.host.timer.projectPathForKey(key);
		const name = this.projectName(key);
		if (!path || !name) return;
		const chip = parent.createEl("a", {cls: "fulcrum-timer-panel__project", text: name});
		chip.addEventListener("click", (ev) => {
			ev.preventDefault();
			void this.host.openProjectSummary(path);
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

const hhmm = (ms: number) => {
	const d = new Date(ms);
	return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
};

function ago(ms: number): string {
	const min = Math.round((Date.now() - ms) / 60_000);
	if (min < 60) return `${Math.max(1, min)}m ago`;
	const h = Math.round(min / 60);
	if (h < 24) return `${h}h ago`;
	const d = Math.round(h / 24);
	return d === 1 ? "yesterday" : `${d}d ago`;
}
