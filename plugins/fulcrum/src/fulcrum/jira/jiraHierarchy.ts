/**
 * Epic Link on deept (TAXONOMY + UCP company-managed template). Same field id on both projects.
 * Stories/tasks/bugs also expose `parent` when the epic is the parent issue.
 */
export const JIRA_EPIC_LINK_FIELD = "customfield_10014";

export const JIRA_ISSUE_HIERARCHY_SEARCH_FIELDS = [
	"summary",
	"updated",
	"status",
	"assignee",
	"issuetype",
	"parent",
	JIRA_EPIC_LINK_FIELD,
] as const;

type JiraIssueTypeJson = {
	name?: string;
	subtask?: boolean;
	hierarchyLevel?: number;
};

type JiraParentJson = {
	key?: string;
	fields?: {issuetype?: JiraIssueTypeJson};
};

export function jiraIsEpicIssueType(issuetype: unknown): boolean {
	const t = issuetype as JiraIssueTypeJson | undefined;
	if (!t) return false;
	if ((t.name ?? "").trim().toLowerCase() === "epic") return true;
	return t.hierarchyLevel === 1;
}

export function jiraIssueTypeLabel(issuetype: unknown): string {
	const t = issuetype as JiraIssueTypeJson | undefined;
	return t?.name?.trim() || "Issue";
}

export function jiraHierarchyLevel(issuetype: unknown): number | null {
	const t = issuetype as JiraIssueTypeJson | undefined;
	return typeof t?.hierarchyLevel === "number" ? t.hierarchyLevel : null;
}

/** Epic this issue rolls up under (null when the issue is an epic or has no epic). */
export function jiraEpicKeyFromFields(fields: Record<string, unknown> | undefined): string | null {
	if (!fields || jiraIsEpicIssueType(fields.issuetype)) return null;
	const parent = fields.parent as JiraParentJson | undefined;
	if (parent?.key?.trim() && jiraIsEpicIssueType(parent.fields?.issuetype)) {
		return parent.key.trim();
	}
	const epicLink = fields[JIRA_EPIC_LINK_FIELD];
	if (typeof epicLink === "string" && epicLink.trim()) return epicLink.trim();
	return null;
}

/** Direct parent for sub-tasks only (story/task/bug parent, not epic rollup). */
export function jiraParentIssueKeyFromFields(fields: Record<string, unknown> | undefined): string | null {
	if (!fields) return null;
	const issuetype = fields.issuetype as JiraIssueTypeJson | undefined;
	if (!issuetype?.subtask) return null;
	const parent = fields.parent as JiraParentJson | undefined;
	return parent?.key?.trim() || null;
}

/** Lucide icon id for a Jira issuetype in the Today sidebar. */
export function jiraIssueTypeIcon(issueTypeName: string | undefined): string {
	const t = (issueTypeName ?? "").trim().toLowerCase();
	if (t === "epic") return "layers";
	if (t === "bug") return "bug";
	if (t === "story") return "bookmark";
	if (t === "task") return "check-square";
	if (t.includes("sub")) return "corner-down-right";
	return "ticket";
}