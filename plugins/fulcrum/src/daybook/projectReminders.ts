import {convertReminderToTaskNote} from "./reminderToTaskNote";
import {Platform, setIcon} from "obsidian";
import type {FulcrumHost} from "../fulcrum/pluginBridge";
import type {IndexedProject} from "../fulcrum/types";
import {readProjectListId} from "../conduit/mapping";
import type {RemindersBridge} from "../conduit/remindersBridge";
import {daybookConnection} from "./connection";
import {projectsByReminderList, renderReminderCards} from "./reminderCard";
import {DaybookRemindersClient, describeMirrorAge, type DaybookMirrorStatus} from "./reminders";

/**
 * The Reminders section on a project's Tasks tab: the open reminders of the project's linked list, as
 * task cards, grouped by section. Renders nothing when the project has no list or Daybook isn't set up.
 * Returns a cleanup function.
 */
export function mountProjectReminders(el: HTMLElement, plugin: FulcrumHost, project: IndexedProject): () => void {
	let disposed = false;
	let timer: number | undefined;
	el.empty();

	const listId = readProjectListId(plugin.app, project, plugin.settings);
	const client = DaybookRemindersClient.fromConnection(daybookConnection(plugin.app, plugin.settings));
	if (!listId || !client) return () => undefined;

	const section = el.createEl("section", {cls: "fulcrum-project-reminders", attr: {"aria-label": "Reminders"}});
	const head = section.createDiv({cls: "fulcrum-project-reminders__head"});
	setIcon(head.createSpan({cls: "fulcrum-project-reminders__icon"}), "bell");
	const titleEl = head.createSpan({cls: "fulcrum-project-reminders__title", text: "Reminders"});
	const countEl = head.createSpan({cls: "fulcrum-project-reminders__count"});
	const refresh = head.createEl("button", {cls: "clickable-icon fulcrum-project-reminders__refresh", attr: {"aria-label": "Refresh"}});
	setIcon(refresh, "refresh-cw");
	const body = section.createDiv({cls: "fulcrum-reminder-cards"});
	const footer = section.createDiv({cls: "fulcrum-reminder-query__footer"});

	let bridge: RemindersBridge | null = null;
	const bridgeReady =
		Platform.isDesktopApp && plugin.settings.conduitEnabled
			? plugin.getRemindersBridge().then((b) => (bridge = b)).catch(() => null)
			: Promise.resolve(null);

	const load = async (): Promise<void> => {
		await bridgeReady;
		let status: DaybookMirrorStatus | null = null;
		try {
			const [rows, st] = await Promise.all([client.reminders({list: [listId]}), client.status().catch(() => null)]);
			if (disposed) return;
			status = st;
			if (rows[0]) titleEl.setText(`Reminders · ${rows[0].list}`);
			countEl.setText(String(rows.filter((r) => !r.parent_uuid).length));
			if (rows.length === 0) {
				body.empty();
				body.createDiv({cls: "fulcrum-reminder-query__empty", text: "No open reminders in this list."});
			} else {
				renderReminderCards(
					body,
					rows,
					{
						app: plugin.app,
						bridge,
						projects: projectsByReminderList(plugin.app, plugin.settings, [project]),
						showProject: false,
						onChanged: load,
						timer: plugin.timer?.control ?? null,
						onConvert: (r, p) => convertReminderToTaskNote(plugin, r, p, bridge).then(() => load()),
					},
					{sections: true},
				);
			}
		} catch (e) {
			if (disposed) return;
			body.empty();
			body.createDiv({cls: "fulcrum-reminder-query-error", text: `Couldn't load reminders: ${e instanceof Error ? e.message : String(e)}`});
		}
		footer.empty();
		const age = describeMirrorAge(status);
		footer.createSpan({
			cls: `fulcrum-reminder-query__updated${age.stale ? " fulcrum-reminder-query__updated--stale" : ""}`,
			text: age.stale && status?.synced_at ? `${age.text} — is Fulcrum Bridge running?` : age.text,
		});
	};

	refresh.addEventListener("click", () => void load());
	body.createDiv({cls: "fulcrum-reminder-query__loading", text: "Loading reminders…"});
	void load();
	const sec = plugin.settings.remindersQueryRefreshSeconds;
	if (sec > 0) timer = window.setInterval(() => void load(), sec * 1000);

	return () => {
		disposed = true;
		if (timer != null) window.clearInterval(timer);
		el.empty();
	};
}
