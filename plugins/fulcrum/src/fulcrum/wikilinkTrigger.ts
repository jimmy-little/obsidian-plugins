export type WikilinkTrigger = {
	/** Index of the first `[` of the opening `[[`. */
	start: number;
	/** Text typed after `[[` up to the caret. */
	query: string;
	/** End of the range to replace (caret, extended over an existing `]]`). */
	end: number;
};

/**
 * Detects an open `[[` immediately before the caret (no closing `]]`, `|`, `#` or newline in
 * between) so a text input can offer note-name completion.
 */
export function findWikilinkTrigger(value: string, caret: number): WikilinkTrigger | null {
	const before = value.slice(0, caret);
	const start = before.lastIndexOf("[[");
	if (start < 0) return null;
	const query = before.slice(start + 2);
	if (/[\]\n|#^]/.test(query)) return null;
	const end = value.startsWith("]]", caret) ? caret + 2 : caret;
	return {start, query, end};
}

/** Replaces the trigger range with a finished `[[linktext]]` and returns the new value + caret. */
export function applyWikilinkCompletion(
	value: string,
	trigger: WikilinkTrigger,
	linktext: string,
): {value: string; caret: number} {
	const insert = `[[${linktext}]]`;
	return {
		value: value.slice(0, trigger.start) + insert + value.slice(trigger.end),
		caret: trigger.start + insert.length,
	};
}
