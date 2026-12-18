import {reminderTimerKey} from "../timer/daybookTimeStore";
import type {TimerControl} from "../timer/timerControl";
import {Menu, Notice, Platform, setIcon} from "obsidian";
import type {App} from "obsidian";
import type {FulcrumSettings} from "../fulcrum/settingsDefaults";
import type {IndexedProject} from "../fulcrum/types";
import {dueChip, taskStatusRingCss} from "../fulcrum/utils/taskAgendaDisplay";
import {resolveProjectAccentCss} from "../fulcrum/utils/projectVisual";
import {readProjectListId} from "../conduit/mapping";
import type {RemindersBridge} from "../conduit/remindersBridge";
import type {FulcrumHost} from "../fulcrum/pluginBridge";
import {showFulcrumReminderContextMenu} from "../fulcrum/reminderContextMenu";
import {nestSubtasks, type DaybookReminder} from "./reminders";
import {markReminderCompleted} from "./reminderOverlay";

/**
 * Apple Reminders drawn as Fulcrum task cards: the same `fulcrum-task-card` markup and classes as
 * TaskCardNote.svelte, so they pick up the same styling, plus a `--reminder` modifier. Plain DOM (not
 * Svelte) so the markdown block and Svelte views share it.
 */

export interface ReminderCardContext {
	app: App;
	/** When given, right-click and ⋯ open the full Fulcrum reminder menu. */
	host?: FulcrumHost;
	/** Bridge for complete/reopen (desktop, on the Mac); null = read-only. */
	bridge: RemindersBridge | null;
	/** Linked project per Reminders list uuid (see projectsByReminderList). */
	projects: Map<string, IndexedProject>;
	/** Show the project (or list) chip: off when every row belongs to the page's own project. */
	showProject: boolean;
	/** Open a project note (project chip). */
	openProject?: (project: IndexedProject) => void;
	/** Dashboard-style compact cards: tighter padding, no notes preview (matches task cards). */
	compact?: boolean;
	/** Called after a change was written to Reminders and pushed to Daybook. */
	onChanged: () => void | Promise<void>;
	/** Daybook timers (Daybook mode): adds a play/stop button. Null or absent = no button. */
	timer?: TimerControl | null;
	/** The reminder has time against it (Fulcrum shows it as in progress, with the total logged). */
	/** Text of the time so far, read live. */
	started?: {elapsed: () => string; live: boolean} | null;
	/** "Convert to TaskNote" (card menu); absent = not offered. */
	onConvert?: (r: DaybookReminder, project: IndexedProject | null) => void | Promise<void>;
}

const TIMER_BUTTON_CLS = "fulcrum-reminder-timer-btn";

/** Set every reminder timer button on screen to running / not running (call when timers change). */
export function syncReminderTimerButtons(control: TimerControl | null, doc: Document = document): void {
	for (const btn of Array.from(doc.querySelectorAll<HTMLElement>(`.${TIMER_BUTTON_CLS}`))) {
		const running = !!control && control.isRunning(btn.dataset.timerKey ?? "");
		if (btn.hasClass("is-running") === running) continue;
		btn.toggleClass("is-running", running);
		btn.setAttr("aria-label", running ? "Stop timer" : "Start timer");
		btn.empty();
		setIcon(btn, running ? "square" : "play");
	}
}

/** Projects that are linked to a Reminders list, keyed by that list's uuid. */
export function projectsByReminderList(
	app: App,
	settings: FulcrumSettings,
	projects: readonly IndexedProject[],
): Map<string, IndexedProject> {
	const out = new Map<string, IndexedProject>();
	for (const p of projects) {
		const id = readProjectListId(app, p, settings);
		if (id) out.set(id, p);
	}
	return out;
}

/** Due text for a reminder: the chip's date wording, plus the time for timed reminders. */
export function reminderDueText(r: DaybookReminder): {text: string; kind: ReturnType<typeof dueChip>["kind"]} {
	if (!r.due_date) return {text: "", kind: "none"};
	const chip = dueChip(r.due_date, r.completed);
	if (!chip.text || r.all_day || !r.due_at) return chip;
	const time = new Date(r.due_at).toLocaleTimeString([], {hour: "numeric", minute: "2-digit"});
	return {...chip, text: chip.text.replace(/^([^(]+?)(\s*\(|$)/, `$1 ${time}$2`)};
}

/**
 * Cards for a set of reminders: subtasks nested under their parent, and section headers when the
 * rows are one list in Reminders' own order.
 */
export function renderReminderCards(
	container: HTMLElement,
	rows: DaybookReminder[],
	ctx: ReminderCardContext,
	opts: {sections: boolean},
): void {
	container.empty();
	const childCount = new Map<string, number>();
	for (const r of rows) if (r.parent_uuid) childCount.set(r.parent_uuid, (childCount.get(r.parent_uuid) ?? 0) + 1);
	const bySection = opts.sections && new Set(rows.map((r) => r.list_uuid)).size === 1 && rows.some((r) => r.section);
	let current: string | null | undefined;
	for (const {row, depth} of nestSubtasks(rows)) {
		if (bySection && depth === 0 && row.section !== current) {
			current = row.section;
			container.createDiv({cls: "fulcrum-reminder-cards__section", text: row.section ?? "Other"});
		}
		container.appendChild(reminderCard(row, depth, childCount.get(row.uuid) ?? 0, ctx));
	}
}

export function reminderCard(
	r: DaybookReminder,
	depth: number,
	subtaskCount: number,
	ctx: ReminderCardContext,
): HTMLElement {
	const project = ctx.projects.get(r.list_uuid) ?? null;
	const card = createDiv({
		cls: ["fulcrum-task-card", "fulcrum-task-card--reminder"],
		attr: {role: "group", "aria-label": `Reminder: ${r.title}`, "data-source": "reminder"},
	});
	if (r.completed) card.addClass("fulcrum-task-card--completed");
	if (depth > 0) card.addClass("fulcrum-task-card--reminder-subtask");
	if (ctx.compact) card.addClass("fulcrum-task-card--compact");
	card.style.setProperty(
		"--fulcrum-task-border",
		project?.color ? resolveProjectAccentCss(project.color) : "var(--interactive-accent)",
	);

	const main = card.createDiv({cls: "fulcrum-task-card__main-row"});

	// Status dot: same ring colors as tasks (overdue, then priority).
	const dot = main.createDiv({
		cls: "fulcrum-task-card__status-dot",
		attr: {role: "button", "aria-label": r.completed ? "Reopen" : "Complete"},
	});
	const canToggle = !!ctx.bridge;
	dot.tabIndex = canToggle ? 0 : -1;
	if (r.completed) {
		dot.addClass("fulcrum-task-card__status-dot--done");
		dot.createSpan({cls: "fulcrum-task-card__check-icon", text: "✓", attr: {"aria-hidden": "true"}});
	} else {
		if (!ctx.started) dot.style.color = taskStatusRingCss({dueDate: r.due_date ?? undefined, priority: r.priority ?? undefined}, false);
		const live = !!ctx.started;
		if (live) dot.addClass("fulcrum-task-card__status-dot--in-progress");
		setIcon(
			dot.createSpan({cls: "fulcrum-task-card__in-progress-icon", attr: {"aria-hidden": "true"}}),
			live ? "circle-arrow-right" : "circle",
		);
	}
	if (!canToggle) {
		dot.addClass("fulcrum-task-card__status-dot--readonly");
		dot.title = Platform.isDesktopApp
			? "Fulcrum Bridge isn't reachable. Open it in Reminders to change it."
			: "Tick it off in Reminders (changes go through Fulcrum Bridge on the Mac).";
	} else {
		dot.title = r.completed ? "Reopen in Reminders" : "Complete in Reminders";
		const toggle = (ev: Event) => {
			ev.preventDefault();
			ev.stopPropagation();
			void toggleCompleted(r, ctx, dot);
		};
		dot.addEventListener("click", toggle);
		dot.addEventListener("keydown", (ev) => {
			if (ev.key === "Enter" || ev.key === " ") toggle(ev);
		});
	}

	const content = main.createDiv({cls: "fulcrum-task-card__content"});
	const timer = ctx.timer;
	if (timer && !r.completed) {
		const key = reminderTimerKey(r.uuid);
		const running = timer.isRunning(key);
		const btn = main.createEl("button", {
			cls: ["clickable-icon", TIMER_BUTTON_CLS],
			attr: {"aria-label": running ? "Stop timer" : "Start timer", "data-timer-key": key},
		});
		btn.toggleClass("is-running", running);
		setIcon(btn, running ? "square" : "play");
		btn.addEventListener("click", (ev) => {
			ev.preventDefault();
			ev.stopPropagation();
			timer.toggle({key, label: r.title, projectPath: project?.file.path ?? null});
		});
	}

	// Card menu: the ⋯ button, or right-click anywhere on the card.
	const showMenu = (ev: MouseEvent) => {
		if (ctx.host) {
			showFulcrumReminderContextMenu(ev, {host: ctx.host, reminder: r, bridge: ctx.bridge, project, onChanged: ctx.onChanged});
			return;
		}
		ev.preventDefault();
		ev.stopPropagation();
		const menu = new Menu();
		if (ctx.onConvert && !r.completed) {
			menu.addItem((i) =>
				i
					.setTitle("Convert to TaskNote")
					.setIcon("file-plus")
					.onClick(() => void ctx.onConvert?.(r, project)),
			);
		}
		if (timer && !r.completed) {
			const key = reminderTimerKey(r.uuid);
			const running = timer.isRunning(key);
			menu.addItem((i) =>
				i
					.setTitle(running ? "Stop timer" : "Start timer")
					.setIcon(running ? "square" : "play")
					.onClick(() => timer.toggle({key, label: r.title, projectPath: project?.file.path ?? null})),
			);
		}
		menu.addItem((i) => i.setTitle("Open in Reminders").setIcon("external-link").onClick(() => window.open(r.reminders_url)));
		menu.showAtMouseEvent(ev);
	};
	if (ctx.host || ctx.onConvert || timer) {
		const more = main.createEl("button", {cls: ["clickable-icon", "fulcrum-reminder-more-btn"], attr: {"aria-label": "More"}});
		setIcon(more, "more-horizontal");
		more.addEventListener("click", showMenu);
	}
	card.addEventListener("contextmenu", showMenu);
	const title = content.createDiv({
		cls: "fulcrum-task-card__title",
		attr: {role: "button", tabindex: "0", title: "Open in Reminders"},
	});
	title.createSpan({cls: "fulcrum-task-card__title-text", text: r.title});
	if (r.flagged) {
		const flag = title.createSpan({cls: "fulcrum-task-card__reminder-flag", attr: {title: "Flagged"}});
		setIcon(flag, "flag");
	}
	if (r.recurrence) title.createSpan({cls: "fulcrum-task-card__recur-icon", text: "↻", attr: {title: "Recurring"}});
	if (subtaskCount > 0) {
		title.createSpan({cls: "fulcrum-task-card__subtask-badge", text: String(subtaskCount), attr: {title: "Subtasks"}});
	}
	const open = (ev: Event) => {
		ev.preventDefault();
		ev.stopPropagation();
		window.open(r.reminders_url);
	};
	title.addEventListener("click", open);
	title.addEventListener("keydown", (ev) => {
		if (ev.key === "Enter" || ev.key === " ") open(ev);
	});

	const chips = content.createDiv({cls: "fulcrum-task-card__metadata"}).createDiv({cls: "fulcrum-task-card__metadata-chips"});

	const kind = chips.createSpan({cls: "fulcrum-task-card__source-kind", attr: {title: "Apple Reminder", "aria-label": "Apple Reminder"}});
	setIcon(kind.createSpan({cls: "fulcrum-task-card__source-kind-icon", attr: {"aria-hidden": "true"}}), "list-todo");

	if (ctx.started) {
		const started = ctx.started;
		const chip = chips.createSpan({cls: "fulcrum-task-card__meta-chip fulcrum-reminder-elapsed", attr: {title: started.live ? "Timer running (total time logged)" : "Time logged"}});
		chip.toggleClass("fulcrum-reminder-elapsed--running", started.live);
		const text = chip.createSpan({text: started.elapsed()});
		if (started.live) {
			const tick = window.setInterval(() => {
				if (!chip.isConnected) return window.clearInterval(tick);
				text.setText(started.elapsed());
			}, 1000);
		}
	}

	const due = reminderDueText(r);
	if (due.text) {
		const chip = chips.createSpan({cls: "fulcrum-task-card__meta-chip fulcrum-task-card__due", attr: {title: "Due"}});
		if (due.kind === "overdue") chip.addClass("fulcrum-task-card__due--overdue");
		if (due.kind === "today") chip.addClass("fulcrum-task-card__due--today");
		setIcon(chip.createSpan({cls: "fulcrum-task-card__meta-icon"}), "calendar");
		chip.createSpan({text: due.text});
	}

	if (ctx.showProject) {
		const chip = chips.createSpan({cls: "fulcrum-task-card__meta-chip fulcrum-task-card__project"});
		chip.createSpan({text: project ? project.name : r.list});
		if (project && ctx.openProject) {
			chip.setAttrs({role: "button", tabindex: "0", title: "Open project"});
			chip.addEventListener("click", (ev) => {
				ev.stopPropagation();
				ctx.openProject?.(project);
			});
		} else {
			chip.title = "Reminders list";
		}
	}

	for (const tag of r.tags) {
		chips.createSpan({cls: "fulcrum-task-card__meta-chip fulcrum-task-card__tag", text: `#${tag}`});
	}

	if (r.url) {
		const link = chips.createEl("a", {
			cls: "fulcrum-task-card__meta-chip fulcrum-task-card__reminder-link",
			href: r.url,
			text: linkLabel(r.url),
		});
		link.addEventListener("click", (ev) => ev.stopPropagation());
	}

	if (r.notes?.trim() && !ctx.compact) {
		content.createDiv({cls: "fulcrum-task-card__reminder-notes", text: r.notes.trim()});
	}
	return card;
}

async function toggleCompleted(r: DaybookReminder, ctx: ReminderCardContext, dot: HTMLElement): Promise<void> {
	const bridge = ctx.bridge;
	if (!bridge || dot.hasClass("is-busy")) return;
	dot.addClass("is-busy");
	try {
		if (r.completed) await bridge.reopen(r.uuid);
		else await bridge.complete(r.uuid);
		markReminderCompleted(r.uuid, !r.completed);
		// Push the change to Daybook now so the refresh shows it, rather than waiting for the bridge.
		await bridge.mirrorSync?.().catch(() => undefined);
		await ctx.onChanged();
	} catch (e) {
		const msg = e instanceof Error ? e.message : String(e);
		new Notice(msg.length < 120 ? msg : "Could not update the reminder.");
	} finally {
		dot.removeClass("is-busy");
	}
}

export function linkLabel(url: string): string {
	if (url.startsWith("obsidian://")) {
		try {
			const file = new URL(url).searchParams.get("file");
			return file ? `↗ ${decodeURIComponent(file).split("/").pop()}` : "↗ Obsidian";
		} catch {
			return "↗ Obsidian";
		}
	}
	try {
		return `↗ ${new URL(url).hostname.replace(/^www\./, "")}`;
	} catch {
		return "↗ link";
	}
}
