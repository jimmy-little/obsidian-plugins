import type {App, TFile} from "obsidian";
import type {DaybookMeetingNote} from "./types";

/**
 * Vault notes carrying meeting frontmatter (`event_id`, `startTime`, optional `occurrence` — the
 * design doc leaves adding `occurrence` to the meeting-note Shortcut as an open decision, so this
 * reads it if present and falls back to the date-only matching rule otherwise).
 *
 * This is a plain, independent scan (metadataCache frontmatter, no VaultIndex dependency) — this
 * module is meant to stay narrow and self-contained (own folder, narrow interface to the rest of
 * Fulcrum, per the design doc's own stated rule), and server-side `vault_items` indexing is coming
 * in a later phase anyway, which will make this client-side scan temporary.
 */
export function findMeetingNotes(app: App): DaybookMeetingNote[] {
	const notes: DaybookMeetingNote[] = [];
	for (const file of app.vault.getMarkdownFiles() as TFile[]) {
		const fm = app.metadataCache.getFileCache(file)?.frontmatter;
		const eventId = fm?.event_id;
		if (typeof eventId !== "string" || !eventId) continue;
		const startTime = typeof fm?.startTime === "string" ? fm.startTime : null;
		const occurrence = typeof fm?.occurrence === "string" ? fm.occurrence : null;
		notes.push({
			path: file.path,
			title: typeof fm?.title === "string" && fm.title ? fm.title : file.basename,
			eventId,
			startTime,
			occurrence,
		});
	}
	return notes;
}
