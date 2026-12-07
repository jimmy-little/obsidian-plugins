export type ActivityChipTone = "open" | "blocked" | "done" | "progress" | "meeting";

const norm = (label: string): string => label.toLowerCase().replace(/[^a-z]+/g, " ").trim();

/** Colour family for a task-status pill, from common status words; null for custom statuses. */
export function statusChipTone(label: string): ActivityChipTone | null {
	const s = norm(label);
	if (!s) return null;
	if (/^(done|complete|completed|closed|resolved|finished|shipped)$/.test(s)) return "done";
	if (/^(blocked|blocker|stuck)$/.test(s)) return "blocked";
	if (/^(in progress|doing|started|wip|working|active)$/.test(s)) return "progress";
	if (/^(open|todo|to do|backlog|new|not started|planned|waiting)$/.test(s)) return "open";
	return null;
}

/** Colour family for a type pill (currently only meetings are coloured). */
export function typeChipTone(label: string): ActivityChipTone | null {
	return norm(label) === "meeting" ? "meeting" : null;
}
