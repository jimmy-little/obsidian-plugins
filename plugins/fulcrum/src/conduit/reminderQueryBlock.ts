/**
 * ```fulcrum-reminders``` blocks: a live view of Apple Reminders inside a note, read from Daybook's mirror
 * (src/daybook/reminders.ts). Nothing is copied into the vault — the block is the only place the reminders
 * appear, and it re-reads them each time it renders.
 *
 * Works on every device Daybook is reachable from. Ticking a reminder off needs Fulcrum Bridge (the Mac
 * that writes Reminders), so on mobile the checkbox is read-only and the title opens Reminders instead.
 *
 * Keys (one per line): due (today|tomorrow|overdue|none|YYYY-MM-DD), list, list-id, project (`this` or a
 * name: its linked Reminders list), section, tags (any of), tags include (all of), completed, flagged,
 * search, limit. Shows open reminders unless `completed: true` (only completed) or `completed: all`.
 */
import {Notice, Platform, TFile, type MarkdownPostProcessorContext} from "obsidian";
import {daybookConnection} from "../daybook/connection";
import type FulcrumPlugin from "../main";
import {
	DaybookRemindersClient,
	describeMirrorAge,
	nestSubtasks,
	type DaybookMirrorStatus,
	type DaybookReminder,
} from "../daybook/reminders";
import {readProjectListId} from "./mapping";
import {filterDaybookReminders, parseReminderQueryConfig, summarizeReminderQuery, type ReminderQueryConfig} from "./reminderFilter";
import type {RemindersBridge} from "./remindersBridge";
import type {IndexedProject} from "../fulcrum/types";

function formatDue(r: DaybookReminder): string | null {
	if (!r.due_date) return null;
	if (r.all_day || !r.due_at) return r.due_date;
	const t = new Date(r.due_at);
	return `${r.due_date} ${t.toLocaleTimeString([], {hour: "numeric", minute: "2-digit"})}`;
}

/** The project for `project: this` (the note is the project, or names it in frontmatter) or by name. */
function resolveProject(plugin: FulcrumPlugin, wanted: string, sourcePath: string): IndexedProject | null {
	const projects = plugin.vaultIndex.getSnapshot().projects;
	if (wanted.toLowerCase() !== "this") {
		const name = wanted.toLowerCase();
		return projects.find((p) => p.name.toLowerCase() === name || p.file.basename.toLowerCase() === name) ?? null;
	}
	const own = plugin.vaultIndex.resolveProjectByPath(sourcePath);
	if (own) return own;
	const file = plugin.app.vault.getAbstractFileByPath(sourcePath);
	const fm = file instanceof TFile ? plugin.app.metadataCache.getFileCache(file)?.frontmatter : undefined;
	const raw = fm?.project;
	const link = (Array.isArray(raw) ? raw[0] : raw) as unknown;
	if (typeof link !== "string") return null;
	const target = link.replace(/^\[\[|\]\]$/g, "").split("|")[0].split("#")[0].trim();
	const dest = plugin.app.metadataCache.getFirstLinkpathDest(target, sourcePath);
	return (dest && plugin.vaultIndex.resolveProjectByPath(dest.path)) ?? null;
}

export function registerReminderQueryBlock(plugin: FulcrumPlugin): void {
	plugin.registerMarkdownCodeBlockProcessor("fulcrum-reminders", (source, el, ctx) => {
		void renderReminderQueryBlock(source, el, ctx, plugin);
	});
}

async function renderReminderQueryBlock(
	source: string,
	el: HTMLElement,
	ctx: MarkdownPostProcessorContext,
	plugin: FulcrumPlugin,
): Promise<void> {
	const config = parseReminderQueryConfig(source);
	if (!config) {
		el.createDiv({cls: "fulcrum-reminder-query-error", text: "Invalid fulcrum-reminders block. Example: due: today"});
		return;
	}
	const client = DaybookRemindersClient.fromConnection(daybookConnection(plugin.app, plugin.settings));
	if (!client) {
		el.createDiv({
			cls: "fulcrum-reminder-query-error",
			text: "Reminders come from Daybook: set its server URL and token secret in Settings → Fulcrum → Daybook.",
		});
		return;
	}

	const wrapper = el.createDiv({cls: "fulcrum-reminder-query"});
	const header = wrapper.createDiv({cls: "fulcrum-reminder-query__header"});
	header.createSpan({cls: "fulcrum-reminder-query__filter", text: summarizeReminderQuery(config)});
	const refreshBtn = header.createEl("button", {text: "↻", cls: "fulcrum-reminder-query__refresh"});
	refreshBtn.setAttribute("aria-label", "Refresh");
	const listEl = wrapper.createDiv({cls: "fulcrum-reminder-query__list"});
	const footer = wrapper.createDiv({cls: "fulcrum-reminder-query__footer"});

	// Ticking off needs the bridge (desktop, on the Mac that has it). Looked up once per render.
	let bridge: RemindersBridge | null = null;
	if (Platform.isDesktopApp && plugin.settings.conduitEnabled) {
		bridge = await plugin.getRemindersBridge().catch(() => null);
	}

	const load = async (): Promise<void> => {
		listEl.empty();
		footer.empty();
		listEl.createDiv({cls: "fulcrum-reminder-query__loading", text: "Loading reminders…"});
		let status: DaybookMirrorStatus | null = null;
		try {
			const listIds = await listFilter(plugin, config, ctx.sourcePath);
			if (listIds === null) {
				listEl.empty();
				listEl.createDiv({
					cls: "fulcrum-reminder-query__empty",
					text: `${config.project === "this" ? "This project" : `Project "${config.project}"`} isn't linked to a Reminders list.`,
				});
				return;
			}
			const [rows, st] = await Promise.all([
				client.reminders({
					list: listIds,
					tag: config.tagsInclude,
					q: config.search,
					flagged: config.flagged,
					status: config.completed === true ? "completed" : config.includeCompleted ? "all" : "open",
				}),
				client.status().catch(() => null),
			]);
			status = st;
			render(listEl, filterDaybookReminders(rows, config), config, plugin, bridge, load);
		} catch (e) {
			listEl.empty();
			const msg = e instanceof Error ? e.message : String(e);
			listEl.createDiv({cls: "fulcrum-reminder-query-error", text: `Failed to load: ${msg}`});
		}
		const age = describeMirrorAge(status);
		footer.createSpan({
			cls: `fulcrum-reminder-query__updated${age.stale ? " fulcrum-reminder-query__updated--stale" : ""}`,
			text: age.stale && status?.synced_at ? `${age.text} — is Fulcrum Bridge running?` : age.text,
		});
	};

	refreshBtn.addEventListener("click", () => void load());
	await load();

	const refreshSec = plugin.settings.remindersQueryRefreshSeconds;
	if (refreshSec > 0) {
		const id = window.setInterval(() => void load(), refreshSec * 1000);
		plugin.register(() => window.clearInterval(id));
	}
}

/** List uuids to ask Daybook for: [] = any list; null = a project was named but has no linked list. */
async function listFilter(plugin: FulcrumPlugin, config: ReminderQueryConfig, sourcePath: string): Promise<string[] | null> {
	if (config.listId) return [config.listId.trim()];
	if (config.project) {
		const project = resolveProject(plugin, config.project, sourcePath);
		const id = project ? readProjectListId(plugin.app, project, plugin.settings) : null;
		return id ? [id] : null;
	}
	return [];
}

function render(
	listEl: HTMLElement,
	rows: DaybookReminder[],
	config: ReminderQueryConfig,
	plugin: FulcrumPlugin,
	bridge: RemindersBridge | null,
	reload: () => Promise<void>,
): void {
	listEl.empty();
	if (rows.length === 0) {
		listEl.createDiv({cls: "fulcrum-reminder-query__empty", text: "No reminders match this filter."});
		return;
	}
	const oneList = new Set(rows.map((r) => r.list_uuid)).size === 1;
	// Section headers only when the block shows one list in Reminders' own order (not sorted by due).
	const bySection = oneList && !config.due && rows.some((r) => r.section);
	let current: string | null | undefined;
	for (const {row, depth} of nestSubtasks(rows)) {
		if (bySection && depth === 0 && row.section !== current) {
			current = row.section;
			listEl.createDiv({cls: "fulcrum-reminder-query__section", text: row.section ?? "Other"});
		}
		renderRow(listEl, row, depth, !oneList, bridge, reload);
	}
}

function renderRow(
	container: HTMLElement,
	r: DaybookReminder,
	depth: number,
	showList: boolean,
	bridge: RemindersBridge | null,
	reload: () => Promise<void>,
): void {
	const row = container.createDiv({cls: "fulcrum-reminder-row"});
	if (depth > 0) row.addClass("fulcrum-reminder-row--subtask");
	if (r.completed) row.addClass("fulcrum-reminder-row--done");

	const checkbox = row.createEl("input", {type: "checkbox", cls: "fulcrum-reminder-row__checkbox"});
	checkbox.checked = r.completed;
	if (!bridge) {
		checkbox.disabled = true;
		checkbox.title = Platform.isDesktopApp
			? "Fulcrum Bridge isn't reachable, so this can't be changed here. Open it in Reminders."
			: "Tick it off in Reminders (changes are made through Fulcrum Bridge on the Mac).";
	} else {
		checkbox.addEventListener("change", () => {
			void (async () => {
				checkbox.disabled = true;
				try {
					if (checkbox.checked) await bridge.complete(r.uuid);
					else await bridge.reopen(r.uuid);
					row.toggleClass("fulcrum-reminder-row--done", checkbox.checked);
					// Push the change to Daybook now so the reload shows it, rather than waiting for the bridge.
					await bridge.mirrorSync?.().catch(() => undefined);
					await reload();
				} catch (e) {
					checkbox.checked = !checkbox.checked;
					checkbox.disabled = false;
					const msg = e instanceof Error ? e.message : String(e);
					new Notice(msg.length < 120 ? msg : "Could not update the reminder.");
				}
			})();
		});
	}

	const text = row.createDiv({cls: "fulcrum-reminder-row__text"});
	const title = text.createEl("a", {cls: "fulcrum-reminder-row__title", text: r.title, href: r.reminders_url});
	title.title = "Open in Reminders";
	if (r.flagged) text.createSpan({cls: "fulcrum-reminder-row__flag", text: " ⚑"});

	const meta: string[] = [];
	const due = formatDue(r);
	if (due) meta.push(`📅 ${due}`);
	if (r.priority) meta.push(r.priority === "high" ? "!!!" : r.priority === "medium" ? "!!" : "!");
	if (showList) meta.push(r.list);
	if (r.tags.length) meta.push(r.tags.map((t) => `#${t}`).join(" "));
	if (meta.length || r.url) {
		const metaEl = text.createDiv({cls: "fulcrum-reminder-row__meta", text: meta.join(" · ")});
		if (r.url) {
			if (meta.length) metaEl.appendText(" · ");
			metaEl.createEl("a", {cls: "fulcrum-reminder-row__link", href: r.url, text: linkLabel(r.url)});
		}
	}
}

function linkLabel(url: string): string {
	if (url.startsWith("obsidian://")) {
		const file = new URL(url).searchParams.get("file");
		return file ? `↗ ${decodeURIComponent(file).split("/").pop()}` : "↗ Obsidian";
	}
	try {
		return `↗ ${new URL(url).hostname.replace(/^www\./, "")}`;
	} catch {
		return "↗ link";
	}
}
