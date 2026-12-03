import {describe, expect, it} from "vitest";
import {
	JIRA_EPIC_LINK_FIELD,
	jiraEpicKeyFromFields,
	jiraIssueTypeIcon,
	jiraIsEpicIssueType,
	jiraParentIssueKeyFromFields,
} from "../jiraHierarchy";

describe("jiraEpicKeyFromFields", () => {
	it("returns null for epic issues", () => {
		expect(
			jiraEpicKeyFromFields({
				issuetype: {name: "Epic", hierarchyLevel: 1},
			}),
		).toBeNull();
	});

	it("prefers epic parent over customfield_10014", () => {
		expect(
			jiraEpicKeyFromFields({
				issuetype: {name: "Bug", hierarchyLevel: 0},
				parent: {key: "TAXONOMY-1", fields: {issuetype: {name: "Epic", hierarchyLevel: 1}}},
				[JIRA_EPIC_LINK_FIELD]: "TAXONOMY-99",
			}),
		).toBe("TAXONOMY-1");
	});

	it("falls back to Epic Link custom field", () => {
		expect(
			jiraEpicKeyFromFields({
				issuetype: {name: "Story", hierarchyLevel: 0},
				[JIRA_EPIC_LINK_FIELD]: "UCP-42",
			}),
		).toBe("UCP-42");
	});
});

describe("jiraParentIssueKeyFromFields", () => {
	it("returns parent only for sub-tasks", () => {
		expect(
			jiraParentIssueKeyFromFields({
				issuetype: {name: "Sub-task", subtask: true},
				parent: {key: "TAXONOMY-10"},
			}),
		).toBe("TAXONOMY-10");
		expect(
			jiraParentIssueKeyFromFields({
				issuetype: {name: "Task", subtask: false},
				parent: {key: "TAXONOMY-10"},
			}),
		).toBeNull();
	});
});

describe("jiraIsEpicIssueType / jiraIssueTypeIcon", () => {
	it("detects epic by hierarchy level", () => {
		expect(jiraIsEpicIssueType({name: "Something", hierarchyLevel: 1})).toBe(true);
	});

	it("maps issuetype names to lucide icon ids", () => {
		expect(jiraIssueTypeIcon("Epic")).toBe("layers");
		expect(jiraIssueTypeIcon("Bug")).toBe("bug");
		expect(jiraIssueTypeIcon("Sub-task")).toBe("corner-down-right");
	});
});