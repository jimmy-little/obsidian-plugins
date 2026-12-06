import {describe, expect, it} from "vitest";
import {buildJiraSidebarFeed} from "../jiraSidebar";
import type {JiraActivityItem, JiraEpicHeader} from "../jiraTypes";

function ticket(
	partial: Pick<JiraActivityItem, "issueKey" | "issueTitle" | "timestampIso"> &
		Partial<JiraActivityItem>,
): JiraActivityItem {
	return {
		key: `jira-ticket:${partial.issueKey}`,
		kind: "ticket",
		url: `https://deept.atlassian.net/browse/${partial.issueKey}`,
		issueTypeName: "Task",
		hierarchyLevel: 0,
		epicKey: null,
		parentIssueKey: null,
		...partial,
	};
}

function comment(
	issueKey: string,
	id: string,
	ts: string,
	excerpt = "hey",
): JiraActivityItem {
	return {
		key: `jira-comment:${issueKey}:${id}`,
		kind: "comment",
		issueKey,
		issueTitle: "Parent title",
		timestampIso: ts,
		url: `https://deept.atlassian.net/browse/${issueKey}?focusedCommentId=${id}`,
		commentExcerpt: excerpt,
	};
}

describe("buildJiraSidebarFeed", () => {
	it("groups children under a synthetic epic header", () => {
		const items: JiraActivityItem[] = [
			ticket({
				issueKey: "TAXONOMY-2",
				issueTitle: "Child",
				timestampIso: "2026-11-17T12:00:00.000Z",
				epicKey: "TAXONOMY-1",
				issueTypeName: "Bug",
			}),
		];
		const epicByKey: Record<string, JiraEpicHeader> = {
			"TAXONOMY-1": {
				issueKey: "TAXONOMY-1",
				issueTitle: "Epic title",
				timestampIso: "2026-11-16T10:00:00.000Z",
				url: "https://deept.atlassian.net/browse/TAXONOMY-1",
			},
		};
		const rows = buildJiraSidebarFeed(items, epicByKey);
		expect(rows).toHaveLength(2);
		expect(rows[0].issueKey).toBe("TAXONOMY-1");
		expect(rows[0].issueTypeName).toBe("Epic");
		expect(rows[0].indentDepth).toBe(0);
		expect(rows[1].issueKey).toBe("TAXONOMY-2");
		expect(rows[1].indentDepth).toBe(1);
	});

	it("nests comments under an assigned parent issue", () => {
		const items: JiraActivityItem[] = [
			ticket({
				issueKey: "TAXONOMY-3",
				issueTitle: "Mine",
				timestampIso: "2026-11-17T11:00:00.000Z",
			}),
			comment("TAXONOMY-3", "c1", "2026-11-17T12:00:00.000Z"),
		];
		const rows = buildJiraSidebarFeed(items, {});
		expect(rows).toHaveLength(2);
		expect(rows[0].kind).toBe("jiraTicket");
		expect(rows[1].kind).toBe("jiraComment");
		expect(rows[1].indentDepth).toBe(1);
	});

	it("keeps comments flat when the parent issue is not assigned", () => {
		const items: JiraActivityItem[] = [
			comment("TAXONOMY-9", "c1", "2026-11-17T12:00:00.000Z"),
		];
		const rows = buildJiraSidebarFeed(items, {});
		expect(rows).toHaveLength(1);
		expect(rows[0].indentDepth).toBe(0);
	});
});