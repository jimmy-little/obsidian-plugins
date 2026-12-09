import {AbstractInputSuggest, getIconIds, setIcon, TFile, TFolder, type App} from "obsidian";

const MAX_SUGGESTIONS = 50;

/** Text-input autocomplete over the vault's folders. */
export class FolderInputSuggest extends AbstractInputSuggest<TFolder> {
	constructor(app: App, private readonly inputEl: HTMLInputElement) {
		super(app, inputEl);
	}

	getSuggestions(query: string): TFolder[] {
		const q = query.trim().toLowerCase();
		return this.app.vault
			.getAllFolders(false)
			.filter((f) => !q || f.path.toLowerCase().includes(q))
			.sort((a, b) => a.path.length - b.path.length || a.path.localeCompare(b.path))
			.slice(0, MAX_SUGGESTIONS);
	}

	renderSuggestion(folder: TFolder, el: HTMLElement): void {
		el.setText(folder.path);
	}

	selectSuggestion(folder: TFolder): void {
		this.inputEl.value = folder.path;
		this.inputEl.dispatchEvent(new Event("input"));
		this.close();
	}
}

/** Text-input autocomplete over Lucide / Obsidian icon ids, each row previewed with its glyph. */
export class IconInputSuggest extends AbstractInputSuggest<string> {
	constructor(app: App, private readonly inputEl: HTMLInputElement) {
		super(app, inputEl);
	}

	getSuggestions(query: string): string[] {
		const q = query.trim().toLowerCase().replace(/^lucide-/, "");
		const ids = getIconIds().map((id) => id.replace(/^lucide-/, ""));
		const unique = [...new Set(ids)];
		const hits = q ? unique.filter((id) => id.includes(q)) : unique;
		return hits
			.sort((a, b) => Number(b.startsWith(q)) - Number(a.startsWith(q)) || a.localeCompare(b))
			.slice(0, MAX_SUGGESTIONS);
	}

	renderSuggestion(id: string, el: HTMLElement): void {
		el.addClass("fulcrum-icon-suggest");
		setIcon(el.createSpan({cls: "fulcrum-icon-suggest__glyph"}), id);
		el.createSpan({text: id});
	}

	selectSuggestion(id: string): void {
		this.inputEl.value = id;
		this.inputEl.dispatchEvent(new Event("input"));
		this.close();
	}
}

/** The `[[partial` ending at `cursor`, if the cursor sits inside an unclosed wikilink. */
export function openWikilinkAt(value: string, cursor: number): {start: number; query: string} | null {
	const before = value.slice(0, cursor);
	const open = before.lastIndexOf("[[");
	if (open < 0) return null;
	const inner = before.slice(open + 2);
	if (/[\]\n]/.test(inner)) return null;
	return {start: open, query: inner};
}

/**
 * Wikilink autocomplete for a single-line text input: typing `[[` suggests notes, and picking one writes a
 * link that resolves unambiguously (the shortest path Obsidian would use).
 */
export class WikilinkInputSuggest extends AbstractInputSuggest<TFile> {
	constructor(app: App, private readonly inputEl: HTMLInputElement) {
		super(app, inputEl);
	}

	getSuggestions(): TFile[] {
		const open = openWikilinkAt(this.inputEl.value, this.inputEl.selectionStart ?? this.inputEl.value.length);
		if (!open) return [];
		const q = open.query.split("|")[0]!.trim().toLowerCase();
		return this.app.vault
			.getMarkdownFiles()
			.filter((f) => !q || f.path.toLowerCase().includes(q))
			.sort((a, b) => {
				const sa = Number(a.basename.toLowerCase().startsWith(q));
				const sb = Number(b.basename.toLowerCase().startsWith(q));
				return sb - sa || a.basename.length - b.basename.length || a.path.localeCompare(b.path);
			})
			.slice(0, MAX_SUGGESTIONS);
	}

	renderSuggestion(file: TFile, el: HTMLElement): void {
		el.createDiv({text: file.basename});
		const dir = file.parent?.path;
		if (dir && dir !== "/") el.createDiv({text: dir, cls: "suggestion-note"});
	}

	selectSuggestion(file: TFile): void {
		const value = this.inputEl.value;
		const cursor = this.inputEl.selectionStart ?? value.length;
		const open = openWikilinkAt(value, cursor);
		if (!open) return;
		const linktext = this.app.metadataCache.fileToLinktext(file, "", true);
		let after = value.slice(cursor);
		if (after.startsWith("]]")) after = after.slice(2);
		const link = `[[${linktext}]]`;
		this.inputEl.value = value.slice(0, open.start) + link + after;
		const pos = open.start + link.length;
		this.inputEl.setSelectionRange(pos, pos);
		this.inputEl.dispatchEvent(new Event("input"));
		this.close();
	}
}
