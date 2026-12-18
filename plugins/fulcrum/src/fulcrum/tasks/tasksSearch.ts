/** Case-insensitive match; every whitespace-separated word of `query` must appear in `text`. */
export function matchesTasksSearch(text: string | undefined | null, query: string): boolean {
	const words = query.toLowerCase().split(/\s+/).filter(Boolean);
	if (words.length === 0) return true;
	const hay = (text ?? "").toLowerCase();
	return words.every((w) => hay.includes(w));
}
