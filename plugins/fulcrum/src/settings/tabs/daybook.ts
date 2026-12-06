import {Notice, Setting} from "obsidian";
import {DaybookClient} from "../../daybook/client";
import {heading, settingsLead} from "../settingsHelpers";
import type {SettingsContext} from "../settingsContext";

export function renderDaybookTab(ctx: SettingsContext): void {
	const {containerEl, plugin} = ctx;

	settingsLead(
		containerEl,
		"Connects Fulcrum to the Daybook server, which serves the Apple Reminders mirror behind " +
			"fulcrum-reminders blocks. Read-only.",
	);

	new Setting(containerEl).setName("Enable Daybook").addToggle((t) =>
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
}
