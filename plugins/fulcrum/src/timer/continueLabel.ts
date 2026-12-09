/** Label for an entry that resumes earlier work: `<label>, Continued` (never stacked). Pure. */
export const CONTINUED_SUFFIX = ", Continued";

export function continuedLabel(label: string): string {
	const base = label.trim().replace(/(,\s*Continued)+$/i, "").trim();
	return `${base}${CONTINUED_SUFFIX}`;
}
