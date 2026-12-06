import {prepareFuzzySearch, type App, type TFile} from "obsidian";
import {applyWikilinkCompletion, findWikilinkTrigger, type WikilinkTrigger} from "./wikilinkTrigger";

const MAX_RESULTS = 8;

function rankFiles(app: App, query: string): TFile[] {
	const files = app.vault.getMarkdownFiles();
	const q = query.trim();
	if (!q) {
		return [...files].sort((a, b) => b.stat.mtime - a.stat.mtime).slice(0, MAX_RESULTS);
	}
	const match = prepareFuzzySearch(q);
	const scored: {file: TFile; score: number}[] = [];
	for (const file of files) {
		const hit = match(file.basename) ?? match(file.path);
		if (hit) scored.push({file, score: hit.score});
	}
	scored.sort((a, b) => b.score - a.score || b.file.stat.mtime - a.file.stat.mtime);
	return scored.slice(0, MAX_RESULTS).map((s) => s.file);
}

/**
 * Svelte action: `[[` note completion for a plain textarea/input.
 * Arrow keys move, Enter/Tab accept, Escape dismisses. While the popup is open, Enter is
 * consumed here (capture phase) so it never reaches the field's own submit handler.
 */
export function wikilinkSuggest(
	node: HTMLTextAreaElement | HTMLInputElement,
	params: {app: App; sourcePath: string},
): {update: (p: {app: App; sourcePath: string}) => void; destroy: () => void} {
	let opts = params;
	let popup: HTMLElement | null = null;
	let items: TFile[] = [];
	let selected = 0;
	let trigger: WikilinkTrigger | null = null;

	function close(): void {
		popup?.remove();
		popup = null;
		items = [];
		trigger = null;
	}

	function render(): void {
		if (!popup) return;
		popup.empty();
		items.forEach((file, i) => {
			const row = popup!.createDiv({
				cls: "suggestion-item fulcrum-wikilink-suggest__item" + (i === selected ? " is-selected" : ""),
			});
			row.createDiv({cls: "fulcrum-wikilink-suggest__name", text: file.basename});
			const folder = file.parent?.path;
			if (folder && folder !== "/") {
				row.createDiv({cls: "fulcrum-wikilink-suggest__path", text: folder});
			}
			row.addEventListener("mousedown", (ev) => {
				ev.preventDefault();
				accept(file);
			});
			row.addEventListener("mousemove", () => {
				if (selected === i) return;
				selected = i;
				render();
			});
		});
	}

	function position(): void {
		if (!popup) return;
		const r = node.getBoundingClientRect();
		popup.style.left = `${r.left}px`;
		popup.style.minWidth = `${Math.min(r.width, 360)}px`;
		const below = window.innerHeight - r.bottom;
		if (below < 220 && r.top > below) {
			popup.style.top = "";
			popup.style.bottom = `${window.innerHeight - r.top + 4}px`;
		} else {
			popup.style.bottom = "";
			popup.style.top = `${r.bottom + 4}px`;
		}
	}

	function accept(file: TFile): void {
		if (!trigger) return;
		const linktext = opts.app.metadataCache.fileToLinktext(file, opts.sourcePath);
		const next = applyWikilinkCompletion(node.value, trigger, linktext);
		node.value = next.value;
		node.setSelectionRange(next.caret, next.caret);
		// Let Svelte's bind:value pick up the change.
		node.dispatchEvent(new Event("input", {bubbles: true}));
		close();
		node.focus();
	}

	function refresh(): void {
		const caret = node.selectionStart ?? node.value.length;
		trigger = findWikilinkTrigger(node.value, caret);
		if (!trigger) return close();
		items = rankFiles(opts.app, trigger.query);
		if (items.length === 0) return close();
		selected = Math.min(selected, items.length - 1);
		if (!popup) {
			popup = document.body.createDiv({cls: "suggestion-container fulcrum-wikilink-suggest"});
			popup.style.position = "fixed";
		}
		render();
		position();
	}

	function onKeydown(ev: KeyboardEvent): void {
		if (!popup || items.length === 0) return;
		if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
			ev.preventDefault();
			const d = ev.key === "ArrowDown" ? 1 : -1;
			selected = (selected + d + items.length) % items.length;
			render();
		} else if (ev.key === "Enter" || ev.key === "Tab") {
			ev.preventDefault();
			ev.stopImmediatePropagation();
			accept(items[selected]!);
		} else if (ev.key === "Escape") {
			ev.preventDefault();
			ev.stopPropagation();
			close();
		}
	}

	const onInput = (): void => refresh();
	const onCaretMove = (): void => {
		if (popup) refresh();
	};

	const el: HTMLElement = node;
	el.addEventListener("keydown", onKeydown as EventListener, true);
	node.addEventListener("input", onInput);
	node.addEventListener("keyup", onCaretMove);
	node.addEventListener("click", onCaretMove);
	node.addEventListener("blur", close);

	return {
		update(p) {
			opts = p;
		},
		destroy() {
			close();
			el.removeEventListener("keydown", onKeydown as EventListener, true);
			node.removeEventListener("input", onInput);
			node.removeEventListener("keyup", onCaretMove);
			node.removeEventListener("click", onCaretMove);
			node.removeEventListener("blur", close);
		},
	};
}
