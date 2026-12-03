import type {App} from "obsidian";
import {VIEW_DAYBOOK_TIMELINE} from "../fulcrum/constants";

/** Reveals the existing Daybook timeline leaf, or opens a new tab. */
export async function revealOrCreateDaybookTimeline(app: App): Promise<void> {
	const existing = app.workspace.getLeavesOfType(VIEW_DAYBOOK_TIMELINE)[0];
	if (existing) {
		await app.workspace.revealLeaf(existing);
		return;
	}
	const leaf = app.workspace.getLeaf("tab");
	await leaf.setViewState({type: VIEW_DAYBOOK_TIMELINE, active: true});
	await app.workspace.revealLeaf(leaf);
}
