import {MarkdownRenderer, type App, type Component} from "obsidian";
import type {FulcrumSettings} from "./settingsDefaults";
import type {VaultIndex} from "./VaultIndex";
import {transformInlineLinkPillsInRoot} from "./inlineLinkPills";

/** Anything that could render differently as markdown/HTML; plain titles skip the renderer. */
const NEEDS_MARKDOWN_RE = /[[\]*_`~<>&]|https?:\/\/|www\./i;

export function activityTitleNeedsMarkdown(title: string): boolean {
	return NEEDS_MARKDOWN_RE.test(title);
}

/**
 * Renders an Activity row title as inline markdown (links, wikilinks, emphasis, code, inline
 * HTML) without block layout: the renderer's wrapping `<p>` is unwrapped.
 */
export async function renderActivityTitleDom(
	app: App,
	component: Component,
	container: HTMLElement,
	title: string,
	sourcePath: string,
	settings: FulcrumSettings,
	vaultIndex: VaultIndex,
): Promise<void> {
	container.empty();
	container.removeClass("markdown-preview-view");

	if (!activityTitleNeedsMarkdown(title)) {
		container.textContent = title;
		return;
	}

	const span = document.createElement("span");
	span.className = "fulcrum-activity-title-inline markdown-rendered";
	await MarkdownRenderer.render(app, title, span, sourcePath, component);

	// Unwrap block wrappers so the title stays inline (single paragraph → its children).
	const paragraphs = Array.from(span.children).filter((c) => c.tagName === "P");
	if (paragraphs.length === span.children.length && paragraphs.length > 0) {
		const frag = document.createDocumentFragment();
		paragraphs.forEach((p, i) => {
			if (i > 0) frag.append(document.createTextNode(" "));
			frag.append(...Array.from(p.childNodes));
		});
		span.empty();
		span.append(frag);
	}

	for (const a of Array.from(span.querySelectorAll<HTMLAnchorElement>("a.external-link"))) {
		a.setAttribute("target", "_blank");
		a.setAttribute("rel", "noopener");
	}

	container.append(span);
	transformInlineLinkPillsInRoot(app, span, sourcePath, settings, vaultIndex);
}
