import type {FulcrumReminder} from "./types";
import type {DaybookReminder} from "../daybook/reminders";
import {todayLocalISODate} from "../fulcrum/utils/dates";

export interface ReminderQueryConfig {
	due?: string;
	tagsInclude?: string[];
	tags?: string[];
	list?: string;
	listId?: string;
	completed?: boolean;
	/** `completed: all` — open and completed together. */
	includeCompleted?: boolean;
	search?: string;
	limit?: number;
	/** `this` = the project of the note the block is in; otherwise a project name. Uses its linked list. */
	project?: string;
	/** Section name (Reminders sections), case-insensitive. */
	section?: string;
	flagged?: boolean;
}

const KEY_VALUE = /^\s*([a-z][\w-]*)\s*:\s*(.+)$/i;

export function parseReminderQueryConfig(source: string): ReminderQueryConfig | null {
	const config: ReminderQueryConfig = {};
	let hasFilter = false;

	for (const line of source.split("\n")) {
		const m = line.match(KEY_VALUE);
		if (!m) continue;
		const key = m[1].trim().toLowerCase();
		const raw = m[2].trim();
		if (!raw) continue;

		switch (key) {
			case "due":
				config.due = raw.toLowerCase();
				hasFilter = true;
				break;
			case "tags":
			case "tag":
				config.tags = raw.split(/[,\s]+/).map(parseTag).filter(Boolean) as string[];
				hasFilter = true;
				break;
			case "tags include":
			case "tag include":
			case "tags_include":
				config.tagsInclude = raw.split(/[,\s]+/).map(parseTag).filter(Boolean) as string[];
				hasFilter = true;
				break;
			case "list":
				config.list = raw;
				hasFilter = true;
				break;
			case "list-id":
			case "list_id":
				config.listId = raw;
				hasFilter = true;
				break;
			case "completed":
				if (/^all$/i.test(raw)) config.includeCompleted = true;
				else config.completed = /^(true|1|yes)$/i.test(raw);
				hasFilter = true;
				break;
			case "search":
				config.search = raw;
				hasFilter = true;
				break;
			case "project":
				config.project = raw.replace(/^\[\[|\]\]$/g, "").trim();
				hasFilter = true;
				break;
			case "section":
				config.section = raw;
				hasFilter = true;
				break;
			case "flagged":
				config.flagged = /^(true|1|yes)$/i.test(raw);
				hasFilter = true;
				break;
			case "limit":
				{
					const n = Number.parseInt(raw, 10);
					if (Number.isFinite(n) && n > 0) config.limit = n;
				}
				break;
			case "name":
				break;
			default:
				break;
		}
	}

	if (!hasFilter && config.limit == null) return null;
	return config;
}

function parseTag(raw: string): string | null {
	const t = raw.trim().replace(/^#/, "");
	return t.length > 0 ? t.toLowerCase() : null;
}

function dueDateOnly(iso: string | null | undefined): string | null {
	if (!iso?.trim()) return null;
	return iso.trim().slice(0, 10);
}

function matchesDue(reminder: FulcrumReminder, due: string): boolean {
	const d = dueDateOnly(reminder.dueDate);
	const today = todayLocalISODate();

	switch (due) {
		case "today":
			return d === today;
		case "tomorrow": {
			const t = new Date();
			t.setDate(t.getDate() + 1);
			const y = t.getFullYear();
			const mo = String(t.getMonth() + 1).padStart(2, "0");
			const day = String(t.getDate()).padStart(2, "0");
			return d === `${y}-${mo}-${day}`;
		}
		case "overdue":
			return d != null && d < today && !reminder.completed;
		case "none":
			return d == null;
		default:
			if (/^\d{4}-\d{2}-\d{2}$/.test(due)) return d === due;
			return false;
	}
}

function reminderTagsLower(reminder: FulcrumReminder): string[] {
	return reminder.tags.map((t) => t.toLowerCase().replace(/^#/, ""));
}

export function filterReminders(
	reminders: FulcrumReminder[],
	config: ReminderQueryConfig,
): FulcrumReminder[] {
	let rows = [...reminders];

	if (config.completed === true) {
		rows = rows.filter((r) => r.completed);
	} else if (config.completed === false) {
		rows = rows.filter((r) => !r.completed);
	}

	if (config.due) {
		rows = rows.filter((r) => matchesDue(r, config.due!));
	}

	if (config.listId) {
		const id = config.listId.trim();
		rows = rows.filter((r) => r.listId === id);
	} else if (config.list) {
		const name = config.list.trim().toLowerCase();
		rows = rows.filter((r) => (r.listName ?? "").toLowerCase() === name);
	}

	if (config.tagsInclude?.length) {
		rows = rows.filter((r) => {
			const tags = reminderTagsLower(r);
			return config.tagsInclude!.every((t) => tags.includes(t));
		});
	}

	if (config.tags?.length) {
		rows = rows.filter((r) => {
			const tags = reminderTagsLower(r);
			return config.tags!.some((t) => tags.includes(t));
		});
	}

	if (config.search?.trim()) {
		const q = config.search.trim().toLowerCase();
		rows = rows.filter(
			(r) =>
				r.title.toLowerCase().includes(q) ||
				r.notes.toLowerCase().includes(q) ||
				(r.listName ?? "").toLowerCase().includes(q),
		);
	}

	rows.sort((a, b) => {
		const ad = dueDateOnly(a.dueDate) ?? "9999-99-99";
		const bd = dueDateOnly(b.dueDate) ?? "9999-99-99";
		if (ad !== bd) return ad.localeCompare(bd);
		return a.title.localeCompare(b.title);
	});

	if (config.limit != null && config.limit > 0) {
		rows = rows.slice(0, config.limit);
	}

	return rows;
}

export function summarizeReminderQuery(config: ReminderQueryConfig): string {
	const parts: string[] = [];
	if (config.due) parts.push(`due: ${config.due}`);
	if (config.tagsInclude?.length) parts.push(`tags: ${config.tagsInclude.map((t) => `#${t}`).join(", ")}`);
	if (config.list) parts.push(`list: ${config.list}`);
	if (config.completed === false) parts.push("open");
	if (config.completed === true) parts.push("completed");
	if (config.search) parts.push(`search: ${config.search}`);
	if (config.project) parts.push(config.project === "this" ? "this project" : `project: ${config.project}`);
	if (config.section) parts.push(`section: ${config.section}`);
	if (config.flagged) parts.push("flagged");
	return parts.length > 0 ? parts.join(" · ") : "all reminders";
}

/**
 * The same filter for rows from Daybook's mirror. The server already applied list, all-of tags, search
 * and open/completed; this adds what it doesn't do: relative due dates, list by name, any-of tags and
 * section. With a due filter, rows sort by due date (as before); otherwise they keep Reminders' order.
 */
export function filterDaybookReminders(rows: DaybookReminder[], config: ReminderQueryConfig): DaybookReminder[] {
	let out = rows;
	if (config.due) {
		const due = config.due;
		out = out.filter((r) => matchesDue({dueDate: r.due_date, completed: r.completed} as FulcrumReminder, due));
	}
	if (!config.listId && config.list) {
		const name = config.list.trim().toLowerCase();
		out = out.filter((r) => r.list.toLowerCase() === name);
	}
	if (config.tags?.length) {
		out = out.filter((r) => {
			const tags = r.tags.map((t) => t.toLowerCase());
			return config.tags!.some((t) => tags.includes(t));
		});
	}
	if (config.section) {
		const name = config.section.trim().toLowerCase();
		out = out.filter((r) => (r.section ?? "").toLowerCase() === name);
	}
	if (config.due) {
		out = [...out].sort((a, b) => {
			const ad = a.due_date ?? "9999-99-99";
			const bd = b.due_date ?? "9999-99-99";
			return ad !== bd ? ad.localeCompare(bd) : a.title.localeCompare(b.title);
		});
	}
	if (config.limit != null && config.limit > 0) out = out.slice(0, config.limit);
	return out;
}
