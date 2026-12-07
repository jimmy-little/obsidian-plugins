import {Notice, SecretComponent, Setting} from "obsidian";
import {DaybookClient} from "../../daybook/client";
import {daybookConnection} from "../../daybook/connection";
import {settingsLead} from "../settingsHelpers";
import type {SettingsContext} from "../settingsContext";

export function renderDaybookTab(ctx: SettingsContext): void {
	const {containerEl, plugin} = ctx;

	settingsLead(
		containerEl,
		"The one Daybook server connection for Fulcrum: fulcrum-reminders blocks (the Apple Reminders " +
			"mirror) and, when Time is set to store entries in Daybook, timers. Leave the URL empty to turn " +
			"Daybook off.",
	);

	new Setting(containerEl)
		.setName("Server URL")
		.setDesc("The same address the Daybook app uses, e.g. https://your-mac.your-tailnet.ts.net")
		.addText((tx) =>
			tx
				.setPlaceholder("https://…")
				.setValue(plugin.settings.daybookServerUrl)
				.onChange(async (v) => {
					plugin.settings.daybookServerUrl = v.trim();
					await plugin.saveSettings();
				}),
		);

	const tokenRow = new Setting(containerEl).setName("API token");
	if (plugin.app.secretStorage) {
		tokenRow
			.setDesc(
				"The Obsidian secret (Settings → Secrets) holding this device's Daybook token. Secrets stay on " +
					"this device, so set it once on each device. The token needs the reminders scope (and the " +
					"timer scopes if timers use Daybook).",
			)
			.addComponent((el) =>
				new SecretComponent(plugin.app, el).setValue(plugin.settings.daybookTokenSecretId).onChange(async (value) => {
					plugin.settings.daybookTokenSecretId = value;
					await plugin.saveSettings();
				}),
			);
	} else {
		tokenRow.setDesc("This version of Obsidian has no secret storage (needs 1.11.4 or newer).");
	}

	new Setting(containerEl).setName("Test connection").addButton((b) =>
		b.setButtonText("Test").onClick(async () => {
			b.setDisabled(true);
			b.setButtonText("Testing…");
			try {
				const conn = daybookConnection(plugin.app, plugin.settings);
				if (!conn) {
					new Notice("Set the server URL and pick the token secret first.");
					return;
				}
				const client = new DaybookClient({serverUrl: conn.url, token: conn.token});
				if (!(await client.checkHealth())) {
					new Notice("Daybook server reachable, but /health didn't return OK.");
					return;
				}
				await client.fetchRange({limit: 1});
				new Notice("Daybook server reachable and the token works.");
			} catch (err) {
				new Notice(err instanceof Error ? err.message : String(err));
			} finally {
				b.setButtonText("Test");
				b.setDisabled(false);
			}
		}),
	);
}
