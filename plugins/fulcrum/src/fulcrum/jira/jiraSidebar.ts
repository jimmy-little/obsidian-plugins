import {jiraActivityFeedItem, type JiraFeedRow} from "./jiraFeedItem";
import {sortJiraActivityNewestFirst} from "./jiraFormat";
import type {JiraActivityItem, JiraEpicHeader} from "./jiraTypes";

const NONE_GROUP = "__none__";

function ts(item: {timestampIso: string}): number {
	return Date.parse(item.timestampIso) || 0;
}

function isAssignedEpicRow(ticket: JiraActivityItem): boolean {
	return ticket.kind === "ticket" && (ticket.hierarchyLevel === 1 || ticket.issueTypeName?.toLowerCase() === "epic");
}

function groupEpicKeyForTicket(ticket: JiraActivityItem): string | null {
	if (ticket.kind !== "ticket") return null;
	if (isAssignedEpicRow(ticket)) return ticket.issueKey;
	return ticket.epicKey?.trim() || null;
}

function syntheticEpicFeedItem(header: JiraEpicHeader): JiraFeedRow {
	const base = jiraActivityFeedItem({
		key: `jira-ticket:${header.issueKey}`,
		kind: "ticket",
		issueKey: header.issueKey,
		issueTitle: header.issueTitle,
		timestampIso: header.timestampIso,
		url: header.url,
		issueTypeName: "Epic",
		hierarchyLevel: 1,
		epicKey: null,
		parentIssueKey: null,
	});
	return {...base, indentDepth: 0};
}

/**
 * Hierarchical standing sidebar: epic (assigned or synthetic) → children → nested comments.
 * Comments stay flat when their issue is not among assigned tickets.
 */
export function buildJiraSidebarFeed(
	items: JiraActivityItem[],
	epicByKey: Record<string, JiraEpicHeader> = {},
): JiraFeedRow[] {
	const tickets = sortJiraActivityNewestFirst(items.filter((i) => i.kind === "ticket"));
	const comments = sortJiraActivityNewestFirst(items.filter((i) => i.kind === "comment"));
	const ticketKeys = new Set(tickets.map((t) => t.issueKey));

	const commentsByIssue = new Map<string, JiraActivityItem[]>();
	const orphanComments: JiraActivityItem[] = [];
	for (const c of comments) {
		if (ticketKeys.has(c.issueKey)) {
			const list = commentsByIssue.get(c.issueKey) ?? [];
			list.push(c);
			commentsByIssue.set(c.issueKey, list);
		} else {
			orphanComments.push(c);
		}
	}

	const epicGroups = new Map<string, JiraActivityItem[]>();
	const epicAssigned = new Map<string, JiraActivityItem>();
	for (const ticket of tickets) {
		if (isAssignedEpicRow(ticket)) {
			epicAssigned.set(ticket.issueKey, ticket);
		}
		const group = groupEpicKeyForTicket(ticket);
		const bucket = group ?? NONE_GROUP;
		const list = epicGroups.get(bucket) ?? [];
		if (!isAssignedEpicRow(ticket)) list.push(ticket);
		epicGroups.set(bucket, list);
	}

	const groupOrder = [...epicGroups.keys()].sort((a, b) => {
		const maxTs = (key: string) =>
			Math.max(0, ...(epicGroups.get(key) ?? []).map(ts), epicAssigned.has(key) ? ts(epicAssigned.get(key)!) : 0);
		return maxTs(b) - maxTs(a);
	});

	const out: JiraFeedRow[] = [];

	const emitTicket = (ticket: JiraActivityItem, depth: number) => {
		out.push({...jiraActivityFeedItem(ticket), indentDepth: depth});
		const nested = commentsByIssue.get(ticket.issueKey) ?? [];
		for (const c of sortJiraActivityNewestFirst(nested)) {
			out.push({...jiraActivityFeedItem(c), indentDepth: depth + 1});
		}
	};

	for (const groupKey of groupOrder) {
		const children = sortJiraActivityNewestFirst(epicGroups.get(groupKey) ?? []);
		if (groupKey === NONE_GROUP) {
			for (const ticket of children) emitTicket(ticket, 0);
			continue;
		}

		const assignedEpic = epicAssigned.get(groupKey);
		const synthetic = epicByKey[groupKey];
		if (assignedEpic) {
			emitTicket(assignedEpic, 0);
		} else if (synthetic) {
			out.push(syntheticEpicFeedItem(synthetic));
		}

		for (const child of children) emitTicket(child, 1);
	}

	for (const c of orphanComments) {
		out.push({...jiraActivityFeedItem(c), indentDepth: 0});
	}

	return out;
}