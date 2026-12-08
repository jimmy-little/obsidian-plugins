/**
 * The open reminders of a project's linked Reminders list, as a Svelte store the project Tasks tab merges
 * into its task list. Loads from Daybook, polls on the configured interval, and looks up the bridge (desktop
 * only) for ticking items off. Reads go through DaybookRemindersClient, so just-completed items stay hidden
 * until Daybook agrees (see reminderOverlay.ts).
 */
import {Platform} from "obsidian";
import {writable, type Readable} from "svelte/store";
import {readProjectListId} from "../conduit/mapping";
import type {RemindersBridge} from "../conduit/remindersBridge";
import type {FulcrumHost} from "../fulcrum/pluginBridge";
import type {IndexedProject} from "../fulcrum/types";
import {daybookConnection} from "./connection";
import {DaybookRemindersClient, type DaybookMirrorStatus, type DaybookReminder} from "./reminders";

export interface ProjectRemindersState {
	/** False when the project has no linked list or Daybook isn't set up: nothing to show. */
	enabled: boolean;
	rows: DaybookReminder[];
	status: DaybookMirrorStatus | null;
	error: string;
	loaded: boolean;
	bridge: RemindersBridge | null;
}

export interface ProjectRemindersStore extends Readable<ProjectRemindersState> {
	load(): Promise<void>;
	/** Begin loading and polling. Call `stop` when the view goes away. */
	start(): void;
	stop(): void;
}

export function createProjectReminders(plugin: FulcrumHost, project: IndexedProject): ProjectRemindersStore {
	const listId = readProjectListId(plugin.app, project, plugin.settings);
	const client = DaybookRemindersClient.fromConnection(daybookConnection(plugin.app, plugin.settings));
	const state = writable<ProjectRemindersState>({
		enabled: !!(listId && client),
		rows: [],
		status: null,
		error: "",
		loaded: false,
		bridge: null,
	});
	let stopped = false;
	let timer: number | undefined;

	const load = async (): Promise<void> => {
		if (!listId || !client) return;
		try {
			const [rows, status] = await Promise.all([client.reminders({list: [listId]}), client.status().catch(() => null)]);
			if (stopped) return;
			state.update((s) => ({...s, rows, status, error: "", loaded: true}));
		} catch (e) {
			if (stopped) return;
			const error = `Couldn't load reminders: ${e instanceof Error ? e.message : String(e)}`;
			state.update((s) => ({...s, error, loaded: true}));
		}
	};

	return {
		subscribe: state.subscribe,
		load,
		start() {
			if (!listId || !client) return;
			stopped = false;
			if (Platform.isDesktopApp && plugin.settings.conduitEnabled) {
				void plugin
					.getRemindersBridge()
					.then((bridge) => {
						if (!stopped) state.update((s) => ({...s, bridge}));
					})
					.catch(() => undefined);
			}
			void load();
			const sec = plugin.settings.remindersQueryRefreshSeconds;
			if (sec > 0) timer = window.setInterval(() => void load(), sec * 1000);
		},
		stop() {
			stopped = true;
			if (timer != null) window.clearInterval(timer);
			timer = undefined;
		},
	};
}
