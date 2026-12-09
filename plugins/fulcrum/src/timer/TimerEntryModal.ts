/**
 * Edit, add or delete one Daybook time entry on any target (note, tasknote or reminder), from the timer
 * panel. Same fields and styling as the note timer widget's editor; no end time means still running.
 */
import {App, Modal, Notice, Setting} from "obsidian";
import {WikilinkInputSuggest} from "../settings/inputSuggests";
import type {TimerControl} from "./timerControl";
import type {TimeEntry} from "./types";

const pad = (n: number) => String(n).padStart(2, "0");
const toLocalInput = (ms: number) => {
	const d = new Date(ms);
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const fromLocalInput = (v: string): number | null => {
	if (!v) return null;
	const ms = new Date(v).getTime();
	return Number.isFinite(ms) ? ms : null;
};

export class TimerEntryModal extends Modal {
	constructor(
		app: App,
		private readonly control: TimerControl,
		private readonly key: string,
		/** Target name, shown in the title and used as the label of a new entry. */
		private readonly targetName: string,
		/** Null: add a new entry. */
		private readonly entry: TimeEntry | null,
	) {
		super(app);
	}

	onOpen(): void {
		const {contentEl, titleEl} = this;
		const e = this.entry;
		titleEl.setText(e ? "Edit time entry" : "Add time entry");
		this.modalEl.addClass("fulcrum-timer-entry-modal");
		contentEl.createDiv({cls: "fulcrum-timer-entry-modal__target", text: this.targetName});

		let label = e?.label ?? this.targetName;
		let start = e?.startTime != null ? toLocalInput(e.startTime) : toLocalInput(Date.now() - 30 * 60_000);
		let end = e ? (e.endTime != null ? toLocalInput(e.endTime) : "") : toLocalInput(Date.now());
		let tags = (e?.tags ?? []).join(", ");

		new Setting(contentEl)
			.setName("Label")
			.setDesc("Type [[ to link a note.")
			.addText((t) => {
				new WikilinkInputSuggest(this.app, t.inputEl);
				t.setValue(label).onChange((v) => (label = v));
			});
		new Setting(contentEl).setName("Start").addText((t) => {
			t.inputEl.type = "datetime-local";
			t.setValue(start).onChange((v) => (start = v));
		});
		new Setting(contentEl)
			.setName("End")
			.setDesc("Leave empty while it's still running.")
			.addText((t) => {
				t.inputEl.type = "datetime-local";
				t.setValue(end).onChange((v) => (end = v));
			});
		new Setting(contentEl).setName("Tags").setDesc("Comma-separated.").addText((t) => t.setValue(tags).onChange((v) => (tags = v)));

		const buttons = new Setting(contentEl);
		if (e) {
			buttons.addButton((b) =>
				b
					.setButtonText("Delete")
					.setWarning()
					.onClick(() => {
						if (!window.confirm(`Delete this entry (${e.label || this.targetName})?`)) return;
						this.control.remove(this.key, e.id);
						this.close();
					}),
			);
		}
		buttons.addButton((b) => b.setButtonText("Cancel").onClick(() => this.close()));
		buttons.addButton((b) =>
			b
				.setButtonText("Save")
				.setCta()
				.onClick(() => {
					try {
						this.control.save(this.key, {
							id: e?.id,
							label: label.trim(),
							startTime: fromLocalInput(start),
							endTime: fromLocalInput(end),
							tags: tags.split(",").map((t) => t.trim().replace(/^#/, "")).filter(Boolean),
						});
						this.close();
					} catch (err) {
						new Notice(err instanceof Error ? err.message : String(err));
					}
				}),
		);
	}

	onClose(): void {
		this.contentEl.empty();
	}
}
