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
import {convertReminderToTaskNote} from "../daybook/reminderToTaskNote";
import {Notice, Platform, TFile, type MarkdownPostProcessorContext} from "obsidian";
import {daybookConnection} from "../daybook/connection";
import {projectsByReminderList, renderReminderCards} from "../daybook/reminderCard";
import type FulcrumPlugin from "../main";
import {
	DaybookRemindersClient,
	describeMirrorAge,
	type DaybookMirrorStatus,
	type DaybookReminder,
} from "../daybook/reminders";
import {readProjectListId} from "./mapping";
import {filterDaybookReminders, parseReminderQueryConfig, summarizeReminderQuery, type ReminderQueryConfig} from "./reminderFilter";
import type {RemindersBridge} from "./remindersBridge";
import type {IndexedProject} from "../fulcrum/types";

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
	const listEl = wrapper.createDiv({cls: "fulcrum-reminder-query__list fulcrum-reminder-cards"});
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
	if (rows.length === 0) {
		listEl.empty();
		listEl.createDiv({cls: "fulcrum-reminder-query__empty", text: "No reminders match this filter."});
		return;
	}
	renderReminderCards(
		listEl,
		rows,
		{
			app: plugin.app,
			host: plugin,
			bridge,
			projects: projectsByReminderList(plugin.app, plugin.settings, plugin.vaultIndex.getSnapshot().projects),
			// A project block already says which project; a cross-list block shows each row's project or list.
			showProject: !config.project,
			openProject: (p) => void plugin.openProjectSummary(p.file.path),
			onChanged: reload,
			timer: plugin.timer?.control ?? null,
			onConvert: (r, p) => convertReminderToTaskNote(plugin, r, p, bridge).then(() => reload()),
		},
		// Sections only in Reminders' own order (not when the block sorts by due).
		{sections: !config.due},
	);
}
