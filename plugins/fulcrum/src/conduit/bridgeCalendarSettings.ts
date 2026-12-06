import {Setting} from "obsidian";
import type {FulcrumSettings} from "../fulcrum/settingsDefaults";
import {fulcrumBridgeEnabled} from "../fulcrum/settingsDefaults";
import {createRemindersBridge} from "./remindersBridge";
import type {BridgeCalendarRow} from "./types";

export type BridgeCalendarHost = {
	settings: FulcrumSettings;
};

export function parseCalendarIdList(raw: string): Set<string> {
	return new Set(raw.split(",").map((s) => s.trim()).filter(Boolean));
}

export function joinCalendarIds(ids: Iterable<string>): string {
	return [...ids].join(",");
}

export type BridgeCalendarLoadResult = {
	rows: BridgeCalendarRow[];
	error: string | null;
};

export async function loadBridgeCalendarRows(
	host: BridgeCalendarHost,
): Promise<BridgeCalendarLoadResult> {
	if (!fulcrumBridgeEnabled(host.settings)) {
		return {rows: [], error: "Enable Fulcrum Bridge or OmniFocus sync above to load calendars."};
	}
	try {
		const bridge = await createRemindersBridge(host.settings);
		const rows = await bridge.calendars();
		if (rows.length === 0) {
			return {
				rows: [],
				error:
					"No calendars returned. Grant Calendar access in System Settings → Privacy & Security → Calendars → FulcrumBridge.",
			};
		}
		return {rows, error: null};
	} catch (e) {
		console.error(e);
		const msg = e instanceof Error ? e.message : String(e);
		return {
			rows: [],
			error: msg.length < 200 ? msg : "Could not load calendars from bridge.",
		};
	}
}

export type BridgeCalendarGroup = {
	key: string;
	title: string;
	rows: BridgeCalendarRow[];
};

/**
 * Groups calendars by account (EKSource), keeping the bridge's order within each group.
 * Groups are sorted by title; rows with no source (older bridge) land in one "Other" group at the end.
 */
export function groupCalendarsBySource(rows: BridgeCalendarRow[]): BridgeCalendarGroup[] {
	const groups = new Map<string, BridgeCalendarGroup>();
	for (const row of rows) {
		const title = row.sourceTitle?.trim() || "";
		const key = row.sourceId?.trim() || (title ? `title:${title}` : "");
		let g = groups.get(key);
		if (!g) {
			g = {key, title: title || "Other", rows: []};
			groups.set(key, g);
		}
		g.rows.push(row);
	}
	const list = [...groups.values()];
	// Two accounts with the same name (e.g. two "Google"): disambiguate the header.
	const counts = new Map<string, number>();
	for (const g of list) counts.set(g.title, (counts.get(g.title) ?? 0) + 1);
	const seen = new Map<string, number>();
	for (const g of list) {
		if ((counts.get(g.title) ?? 0) < 2) continue;
		const n = (seen.get(g.title) ?? 0) + 1;
		seen.set(g.title, n);
		g.title = `${g.title} (${n})`;
	}
	return list.sort((a, b) => {
		if (a.key === "" && b.key !== "") return 1;
		if (b.key === "" && a.key !== "") return -1;
		return a.title.localeCompare(b.title);
	});
}

export function renderCalendarIdPicker(
	containerEl: HTMLElement,
	opts: {
		sectionTitle: string;
		sectionDesc?: string;
		rows: BridgeCalendarRow[];
		selectedIds: Set<string>;
		onToggle: (ids: Set<string>) => void | Promise<void>;
	},
): void {
	if (opts.sectionTitle) {
		containerEl.createEl("h4", {text: opts.sectionTitle, cls: "fulcrum-settings-heading"});
	}
	if (opts.sectionDesc) {
		containerEl.createEl("p", {text: opts.sectionDesc, cls: "fulcrum-settings-lead"});
	}
	const listEl = containerEl.createDiv({cls: "fulcrum-bridge-calendar-picker"});
	if (opts.rows.length === 0) return;
	// Shared across groups so toggles in one account don't drop picks made in another.
	let selected = new Set(opts.selectedIds);
	const groups = groupCalendarsBySource(opts.rows);
	// Only skip headers when the bridge sent no account info at all (older bridge builds).
	const showHeaders = !(groups.length === 1 && groups[0]!.key === "");
	for (const group of groups) {
		const groupEl = listEl.createDiv({cls: "fulcrum-bridge-calendar-group"});
		if (showHeaders) {
			groupEl.createDiv({cls: "fulcrum-bridge-calendar-group-title", text: group.title});
		}
		for (const cal of group.rows) {
			const s = new Setting(groupEl).setName(cal.title).addToggle((t) =>
				t.setValue(selected.has(cal.id)).onChange((v) => {
					const next = new Set(selected);
					if (v) next.add(cal.id);
					else next.delete(cal.id);
					selected = next;
					void opts.onToggle(next);
				}),
			);
			if (cal.color) {
				const dot = s.nameEl.createSpan({cls: "fulcrum-bridge-calendar-dot"});
				dot.style.backgroundColor = cal.color;
				s.nameEl.prepend(dot);
			}
		}
	}
}
