import {Notice, Platform, Setting} from "obsidian";
import type FulcrumPlugin from "../main";
import {addConduitBridgeSettingsRow} from "./actions";
import {cleanupRemindersConduitMetadata} from "./conduitMigration";
import {heading, settingsLead} from "../settings/settingsHelpers";
import {bumpSettingsRevision} from "../fulcrum/stores";
import {parseRemindersOpenTarget} from "./mapping";

export function displayConduitSettings(
	containerEl: HTMLElement,
	plugin: FulcrumPlugin,
	refresh?: () => void,
): void {
	heading(containerEl, "Apple Reminders");

	settingsLead(
		containerEl,
		"Reminders stay in Apple Reminders. Fulcrum Bridge on the Mac mirrors them into Daybook, and fulcrum-reminders blocks show them from there on any device; nothing is copied into the vault. The bridge itself (macOS) is only needed to tick reminders off, link projects to lists and convert tasks.",
	);

	new Setting(containerEl)
		.setName("Block refresh (seconds)")
		.setDesc("Auto-refresh fulcrum-reminders blocks. 0 = manual only.")
		.addText((t) =>
			t
				.setValue(String(plugin.settings.remindersQueryRefreshSeconds))
				.onChange(async (v) => {
					plugin.settings.remindersQueryRefreshSeconds = Math.max(
						0,
						Number.parseInt(v, 10) || 0,
					);
					await plugin.saveSettings();
				}),
		);

	if (!Platform.isMacOS) return;

	new Setting(containerEl)
		.setName("Use Fulcrum Bridge")
		.setDesc("Requires Fulcrum Bridge with Reminders permission.")
		.addToggle((tg) =>
			tg.setValue(plugin.settings.conduitEnabled).onChange(async (v) => {
				plugin.settings.conduitEnabled = v;
				await plugin.saveSettings();
				bumpSettingsRevision();
				await plugin.restartConduit();
				refresh?.();
			}),
		);

	if (!plugin.settings.conduitEnabled) return;

	new Setting(containerEl)
		.setName("Header pill")
		.setDesc("Where the project header pill opens when a Reminders list is linked.")
		.addDropdown((d) =>
			d
				.addOption("reminders", "Open Reminders")
				.addOption("goodtask", "Open GoodTask")
				.setValue(parseRemindersOpenTarget(plugin.settings.remindersOpenTarget))
				.onChange(async (v) => {
					plugin.settings.remindersOpenTarget = parseRemindersOpenTarget(v);
					await plugin.saveSettings();
					bumpSettingsRevision();
				}),
		);

	textSetting(
		plugin,
		containerEl,
		"remindersBridgeUrl",
		"Bridge URL",
		"Fulcrum Bridge HTTP API (default http://127.0.0.1:9247).",
	);
	textSetting(plugin, containerEl, "remindersBridgeToken", "Bridge token (optional)");

	textSetting(
		plugin,
		containerEl,
		"conduitInboxListName",
		"Inbox list name",
		"Fallback Reminders list when converting unlinked tasks without a project list.",
	);
	textSetting(plugin, containerEl, "conduitReminderListIdField", "Project list id field");
	textSetting(
		plugin,
		containerEl,
		"taskNotesArchiveFolder",
		"Task note archive folder",
		"Where task notes move after Convert to Reminder (unlinked lists only).",
	);

	new Setting(containerEl)
		.setName("Sync project colors to lists")
		.setDesc("When setting a project's Reminders list, apply project color (best-effort in EventKit).")
		.addToggle((tg) =>
			tg.setValue(plugin.settings.conduitSyncListColors).onChange(async (v) => {
				plugin.settings.conduitSyncListColors = v;
				await plugin.saveSettings();
			}),
		);

	addConduitBridgeSettingsRow(containerEl, plugin);

	heading(containerEl, "Migration from remctl / Conduit");
	containerEl.createEl("p", {
		text: "Optional: strip leftover obsidian:// links from Reminder notes.",
		cls: "fulcrum-settings-lead",
	});
	new Setting(containerEl)
		.setName("Clean up Reminders notes")
		.setDesc("Strip obsidian:// links from reminders in project-linked lists.")
		.addButton((btn) => {
			btn.setButtonText("Clean Reminders").onClick(() => {
				void (async () => {
					try {
						const {updated, scanned} = await cleanupRemindersConduitMetadata(plugin);
						if (updated === 0) {
							new Notice(
								scanned > 0
									? `Scanned ${scanned} reminders — no Conduit metadata to remove.`
									: "No reminders in linked project lists.",
							);
							return;
						}
						new Notice(`Cleaned Conduit metadata from ${updated} reminder(s).`);
					} catch (e) {
						console.error(e);
						const msg = e instanceof Error ? e.message : String(e);
						new Notice(msg.length < 120 ? msg : "Could not clean up Reminders metadata.");
					}
				})();
			});
		});
}

function textSetting(
	plugin: FulcrumPlugin,
	containerEl: HTMLElement,
	key: keyof FulcrumPlugin["settings"],
	name: string,
	desc?: string,
): void {
	const row = new Setting(containerEl).setName(name);
	if (desc) row.setDesc(desc);
	const v = plugin.settings[key];
	const str = typeof v === "string" ? v : String(v);
	row.addText((t) =>
		t.setValue(str).onChange(async (value) => {
			(plugin.settings as unknown as Record<string, unknown>)[key as string] = value;
			await plugin.saveSettings();
			if (key === "remindersBridgeUrl" || key === "remindersBridgeToken") {
				plugin.conduit?.invalidateBridge();
			}
		}),
	);
}
