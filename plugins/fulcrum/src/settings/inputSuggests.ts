import {AbstractInputSuggest, getIconIds, setIcon, TFolder, type App} from "obsidian";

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
