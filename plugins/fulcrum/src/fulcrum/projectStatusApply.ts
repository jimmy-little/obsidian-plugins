import type {App} from "obsidian";
import {TFile} from "obsidian";
import {Notice} from "obsidian";
import {moveProjectToStatusFolder} from "./projectCompletion";
import type {FulcrumHost} from "./pluginBridge";
import {parseList, resolveProjectsRoot} from "./settingsDefaults";
import type {FulcrumSettings} from "./settingsDefaults";
import {getImmediateSubfolderNames} from "./utils/paths";

/** Same option list as {@link ChangeProjectStatusModal} (folders + configured statuses). */
export function getProjectStatusOptions(app: App, s: FulcrumSettings): string[] {
	const projectsRoot = resolveProjectsRoot(s);
	const useSubfolders = s.projectStatusIndication === "subfolder" && projectsRoot.trim().length > 0;
	const configured = parseList(s.projectStatuses)
		.map((x) => x.trim())
		.filter(Boolean);
	if (useSubfolders) {
		const folderNames = getImmediateSubfolderNames(app.vault, projectsRoot);
		// A project not yet filed into a status folder sits directly under the root in its own
		// same-shaped folder (root/My Project/My Project.md) — indistinguishable from a real
		// root/StatusName/Project.md status folder by name alone. When a status allowlist is
		// configured, trust only folder names that are actually on it so unfiled project folders
		// don't leak into the dropdown as bogus statuses.
		if (configured.length > 0) {
			const configuredLower = new Set(configured.map((x) => x.toLowerCase()));
			const recognizedFolders = folderNames.filter((n) => configuredLower.has(n.toLowerCase()));
			const recognizedLower = new Set(recognizedFolders.map((n) => n.toLowerCase()));
			const extra = configured.filter((x) => !recognizedLower.has(x.toLowerCase()));
			return recognizedFolders.length > 0 ? [...recognizedFolders, ...extra] : configured;
		}
		return folderNames.length > 0 ? folderNames : configured;
	}
	return configured;
}

export type ApplyProjectStatusOptions = {
	setFrontmatter: boolean;
	updateFolder: boolean;
	quiet?: boolean;
	skipRebuild?: boolean;
};

/**
 * Update project status (frontmatter and/or folder move) and rebuild the index.
 * @returns New file path when a folder move occurred.
 */
export async function applyProjectStatusChange(
	app: App,
	host: FulcrumHost,
	projectPath: string,
	selectedStatus: string,
	options: ApplyProjectStatusOptions,
): Promise<string | undefined> {
	const f = app.vault.getAbstractFileByPath(projectPath);
	if (!(f instanceof TFile)) {
		new Notice("Project file not found.");
		throw new Error("Fulcrum: project file not found");
	}

	if (options.setFrontmatter) {
		const statusKey = host.settings.projectStatusField.trim().replace(/:+$/u, "") || "status";
		// Preserve the configured casing (e.g. "ONGOING") instead of forcing lowercase.
		const statusValue = selectedStatus.trim();
		await app.fileManager.processFrontMatter(f, (fm) => {
			(fm as Record<string, unknown>)[statusKey] = statusValue;
		});
	}

	let newPath: string | undefined;
	if (options.updateFolder) {
		newPath = await moveProjectToStatusFolder(app, f, host.settings, selectedStatus);
	}

	if (!options.skipRebuild) {
		await host.vaultIndex.rebuild();
	}
	if (!options.quiet) {
		new Notice("Project status updated.");
	}
	return newPath;
}

/** Defaults for quick actions (context menu): match initial toggles in {@link ChangeProjectStatusModal}. */
export function defaultApplyStatusOptions(host: FulcrumHost): ApplyProjectStatusOptions {
	const updateFolder =
		host.settings.projectStatusIndication === "subfolder" &&
		resolveProjectsRoot(host.settings).trim().length > 0;
	return {setFrontmatter: true, updateFolder};
}
