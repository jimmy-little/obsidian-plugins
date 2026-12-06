import {parseDateTime} from "../utils/dateTimeParse";
import type {JiraActivityItem} from "./jiraTypes";

/** Minimal feed shape for Jira rows (timeline + sidebar). */
export type JiraFeedRow = {
	key: string;
	kind: "jiraTicket" | "jiraComment";
	title: string;
	startMinutes: number | null;
	durationMinutes: null;
	subtitle?: string;
	subtitleMultiline?: boolean;
	externalUrl: string;
	issueKey: string;
	issueTitle: string;
	timestampIso: string;
	issueTypeName?: string;
	indentDepth?: number;
};

/** Jira ticket/comment → a feed row, placed by the local time of `timestampIso`. */
export function jiraActivityFeedItem(item: JiraActivityItem): JiraFeedRow {
	const timing = parseDateTime(item.timestampIso);
	const isComment = item.kind === "comment";
	return {
		key: item.key,
		kind: isComment ? "jiraComment" : "jiraTicket",
		title: `${item.issueKey} | ${item.issueTitle}`,
		startMinutes: timing?.minutesFromMidnight ?? null,
		durationMinutes: null,
		subtitle: isComment && item.commentExcerpt ? item.commentExcerpt : undefined,
		subtitleMultiline: isComment && Boolean(item.commentExcerpt),
		externalUrl: item.url,
		issueKey: item.issueKey,
		issueTitle: item.issueTitle,
		timestampIso: item.timestampIso,
		issueTypeName: item.issueTypeName,
		indentDepth: 0,
	};
}