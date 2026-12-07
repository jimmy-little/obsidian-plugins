/**
 * "Start timer on…": pick any note or open Apple Reminder and start a timer on it (ending whatever runs).
 * Notes come from the vault; reminders from Daybook's mirror, loaded when the picker opens.
 */
import {FuzzySuggestModal, type FuzzyMatch, TFile} from "obsidian";
import {daybookConnection} from "../daybook/connection";
import {projectsByReminderList} from "../daybook/reminderCard";
import {DaybookRemindersClient} from "../daybook/reminders";
import type {FulcrumSettings} from "../fulcrum/settingsDefaults";
import type {VaultIndex} from "../fulcrum/VaultIndex";
import type {App} from "obsidian";
import {reminderTimerKey} from "./daybookTimeStore";
import type {TimerControl, TimerTarget} from "./timerControl";

/** What the picker needs from the plugin: the app, settings, index, and the timer's name lookup. */
export interface StartTimerHost {
	readonly app: App;
	readonly settings: FulcrumSettings;
	readonly vaultIndex: VaultIndex;
	readonly timer: {timerTargetName(key: string): string};
}

interface Item extends TimerTarget {
	kind: "note" | "reminder";
	/** Folder (notes) or list (reminders), shown under the name. */
	detail: string;
}

export class StartTimerModal extends FuzzySuggestModal<Item> {
	private items: Item[];

	constructor(
		private readonly host: StartTimerHost,
		private readonly control: TimerControl,
	) {
		super(host.app);
		this.setPlaceholder("Start a timer on a note or reminder…");
		// Recently edited notes first; reminders are put ahead of them once loaded.
		this.items = this.noteItems();
		void this.loadReminders();
	}

	getItems(): Item[] {
		return this.items;
	}

	getItemText(item: Item): string {
		return `${item.label} ${item.detail}`;
	}

	renderSuggestion(match: FuzzyMatch<Item>, el: HTMLElement): void {
		const item = match.item;
		el.addClass("fulcrum-start-timer-suggestion");
		el.createDiv({cls: "fulcrum-start-timer-suggestion__name", text: `${item.kind === "reminder" ? "🔔 " : ""}${item.label}`});
		el.createDiv({cls: "fulcrum-start-timer-suggestion__detail", text: item.detail});
	}

	onChooseItem(item: Item): void {
		this.control.start(item);
	}

	private noteItems(): Item[] {
		const timer = this.host.timer;
		return this.host.app.vault
			.getMarkdownFiles()
			.sort((a, b) => b.stat.mtime - a.stat.mtime)
			.map((f: TFile) => ({
				kind: "note" as const,
				key: f.path,
				label: timer.timerTargetName(f.path),
				detail: f.parent?.path && f.parent.path !== "/" ? f.parent.path : "",
			}));
	}

	private async loadReminders(): Promise<void> {
		const client = DaybookRemindersClient.fromConnection(daybookConnection(this.host.app, this.host.settings));
		if (!client) return;
		try {
			const rows = await client.reminders({status: "open"});
			const byList = projectsByReminderList(this.host.app, this.host.settings, this.host.vaultIndex.getSnapshot().projects);
			const reminders: Item[] = rows.map((r) => {
				const project = byList.get(r.list_uuid) ?? null;
				return {
					kind: "reminder" as const,
					key: reminderTimerKey(r.uuid),
					label: r.title,
					detail: project ? `${r.list} · ${project.name}` : r.list,
					projectPath: project?.file.path ?? null,
				};
			});
			this.items = [...reminders, ...this.items];
			// Re-run the current query so reminders show up without retyping.
			this.inputEl.dispatchEvent(new Event("input"));
		} catch (e) {
			console.warn("Fulcrum: couldn't load reminders for the timer picker", e);
		}
	}
}
