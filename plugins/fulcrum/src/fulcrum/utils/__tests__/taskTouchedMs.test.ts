import {describe, expect, it, vi} from "vitest";

vi.mock("obsidian", () => ({requestUrl: vi.fn(), TFile: class {}, MarkdownView: class {}, Notice: class {}}));

import type {IndexedTask} from "../../types";
import {taskTouchedMs} from "../projectActivity";

const NOW = Date.parse("2026-12-08T12:00:00");
const task = (extra: Partial<IndexedTask>) =>
	({file: {stat: {mtime: NOW}}, createdAtMs: Date.parse("2026-05-22T12:00:00"), ...extra}) as unknown as IndexedTask;

describe("taskTouchedMs", () => {
	it("prefers the task's own dateModified", () => {
		const ms = Date.parse("2026-07-01T10:00:00");
		expect(taskTouchedMs(task({modifiedAtMs: ms}), NOW)).toBe(ms);
	});
	it("uses the scheduled day, then due day, when in the past", () => {
		expect(taskTouchedMs(task({scheduledDate: "2026-07-03", dueDate: "2026-07-09"}), NOW)).toBe(
			Date.parse("2026-07-03T12:00:00"),
		);
		expect(taskTouchedMs(task({dueDate: "2026-07-09"}), NOW)).toBe(Date.parse("2026-07-09T12:00:00"));
	});
	it("ignores future dates and falls back to created, never mtime", () => {
		expect(taskTouchedMs(task({dueDate: "2027-01-01"}), NOW)).toBe(Date.parse("2026-05-22T12:00:00"));
	});
});
