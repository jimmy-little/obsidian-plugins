import {describe, expect, it, vi} from "vitest";

vi.mock("obsidian", () => ({MarkdownView: class {}}));

import {taskTimerTarget} from "../taskTimerTarget";

const file = (path: string) => ({path, basename: path.split("/").pop()!} as never);

describe("taskTimerTarget", () => {
	it("a task note tracks on itself", () => {
		const t = taskTimerTarget({source: "taskNote", title: "Write spec", file: file("Tasks/Write spec.md"), projectFile: file("Projects/Alpha.md")});
		expect(t).toMatchObject({path: "Tasks/Write spec.md", projectName: "Alpha", matchByLabel: false});
	});
	it("an inline task with a project logs on the project note, labelled with its title", () => {
		const t = taskTimerTarget({source: "inline", title: "Email Sam", file: file("Daily/2026-12-07.md"), projectFile: file("Projects/Alpha.md")});
		expect(t).toMatchObject({path: "Projects/Alpha.md", projectName: "Alpha", matchByLabel: true});
		expect(t.title).toContain("Email Sam");
	});
	it("an inline task without a project logs on its own note and does not touch its frontmatter", () => {
		const t = taskTimerTarget({source: "inline", title: "Email Sam", file: file("Daily/2026-12-07.md"), projectFile: null});
		expect(t).toMatchObject({path: "Daily/2026-12-07.md", projectName: null, matchByLabel: true});
	});
});
