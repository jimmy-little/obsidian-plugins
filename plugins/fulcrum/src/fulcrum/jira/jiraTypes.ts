export type JiraActivityKind = "ticket" | "comment";

/**
 * One row of Jira activity for the Today view: either a ticket assigned to the configured
 * account (TAXONOMY and UCP/Core Library), or a comment @mentioning it on any project.
 * Read-only — never written back to Jira.
 */
export interface JiraActivityItem {
	/** Unique key for list rendering / dedupe. */
	key: string;
	kind: JiraActivityKind;
	issueKey: string;
	issueTitle: string;
	/** ISO 8601 datetime (ticket: `fields.updated`; comment: `comment.created`). Drives sort + day bucketing. */
	timestampIso: string;
	/** Browse link (ticket) or `?focusedCommentId=` deep link (comment). */
	url: string;
	/** Plain-text excerpt, comments only. */
	commentExcerpt?: string;
	/** Jira `issuetype.name` when known (assigned-ticket fetch). */
	issueTypeName?: string;
	hierarchyLevel?: number | null;
	/** Epic key this issue belongs under (`customfield_10014` / epic parent). */
	epicKey?: string | null;
	/** Sub-task parent issue key when applicable. */
	parentIssueKey?: string | null;
}

/** Epic metadata fetched when children are assigned but the epic itself is not. */
export interface JiraEpicHeader {
	issueKey: string;
	issueTitle: string;
	timestampIso: string;
	url: string;
}

export interface JiraConnectionResult {
	ok: boolean;
	message: string;
}

export interface JiraActivityResult {
	items: JiraActivityItem[];
	/** Epics referenced by assigned children but not in `items` as tickets. */
	epicByKey?: Record<string, JiraEpicHeader>;
	error?: string;
}
