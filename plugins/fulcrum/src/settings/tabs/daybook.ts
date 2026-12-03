import {Notice, Platform, Setting} from "obsidian";
import {daybookCalAvailable, daybookCalStatus, DaybookCalendarBridgeError} from "../../daybook/calendarBridge";
import {DaybookClient} from "../../daybook/client";
import {heading, settingsLead} from "../settingsHelpers";
import type {SettingsContext} from "../settingsContext";

export function renderDaybookTab(ctx: SettingsContext): void {
	const {containerEl, plugin} = ctx;

	settingsLead(
		containerEl,
		"The Daybook unified timeline: a read-only pane over the Daybook server's /v1/timeline/range " +
			"(logs, timers, trips, health, tasks, tallies) plus calendar events read locally on this Mac. " +
			"Never writes anything to Daybook or to the calendar.",
	);

	new Setting(containerEl).setName("Enable Daybook timeline").addToggle((t) =>
		t.setValue(plugin.settings.daybookEnabled).onChange(async (v) => {
			plugin.settings.daybookEnabled = v;
			await plugin.saveSettings();
		}),
	);

	heading(containerEl, "Server");
	new Setting(containerEl).setName("Server URL").addText((tx) =>
		tx
			.setPlaceholder("http://localhost:8787")
			.setValue(plugin.settings.daybookServerUrl)
			.onChange(async (v) => {
				plugin.settings.daybookServerUrl = v;
				await plugin.saveSettings();
			}),
	);
	const tokenRow = new Setting(containerEl).setName("Server token");
	tokenRow.addText((tx) => {
		tx.inputEl.type = "password";
		tx.setPlaceholder("Bearer token").setValue(plugin.settings.daybookToken);
		tx.onChange(async (v) => {
			plugin.settings.daybookToken = v;
			await plugin.saveSettings();
		});
	});
	tokenRow.addButton((b) =>
		b.setButtonText("Test connection").onClick(async () => {
			b.setDisabled(true);
			try {
				const client = new DaybookClient({
					serverUrl: plugin.settings.daybookServerUrl,
					token: plugin.settings.daybookToken,
				});
				const ok = await client.checkHealth();
				if (!ok) {
					new Notice("Daybook server reachable, but /health didn't return OK.");
					return;
				}
				await client.fetchRange({limit: 1});
				new Notice("Daybook server reachable and the range endpoint responded.");
			} catch (err) {
				new Notice(err instanceof Error ? err.message : String(err));
			} finally {
				b.setDisabled(false);
			}
		}),
	);

	heading(containerEl, "Calendar (macOS Calendar, read locally)");
	settingsLead(
		containerEl,
		"Reads events via daybook-cal, a small Swift CLI (Daybook repo, spikes/calendar-bridge/) " +
			"installed next to Fulcrum in this vault's plugin folder — a separate binary, not part of " +
			"Fulcrum's own build. Desktop only. Calendar content is never sent to the Daybook server.",
	);
	if (!Platform.isDesktopApp) {
		settingsLead(containerEl, "Not available on this device (desktop only).");
	} else {
		const calRow = new Setting(containerEl).setName("Calendar bridge");
		calRow.addButton((b) =>
			b.setButtonText("Check status").onClick(async () => {
				b.setDisabled(true);
				try {
					if (!daybookCalAvailable(plugin)) {
						new Notice(
							"daybook-cal isn't installed here yet. Build it with spikes/calendar-bridge/cli/build.sh " +
								"in the Daybook repo, then copy the binary to this vault's " +
								".obsidian/plugins/fulcrum/daybook-cal (see install.sh there).",
						);
						return;
					}
					const status = await daybookCalStatus(plugin);
					new Notice(`Calendar access: ${status}`);
				} catch (err) {
					new Notice(err instanceof DaybookCalendarBridgeError || err instanceof Error ? err.message : String(err));
				} finally {
					b.setDisabled(false);
				}
			}),
		);
	}
}
