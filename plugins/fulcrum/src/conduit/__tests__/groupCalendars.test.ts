import {describe, expect, it, vi} from "vitest";

vi.mock("obsidian", () => ({Setting: class {}}));

import {groupCalendarsBySource} from "../bridgeCalendarSettings";

describe("groupCalendarsBySource", () => {
	it("separates same-named calendars by account and sorts accounts", () => {
		const groups = groupCalendarsBySource([
			{id: "1", title: "Work", sourceId: "g", sourceTitle: "me@gmail.com"},
			{id: "2", title: "Work", sourceId: "i", sourceTitle: "iCloud"},
			{id: "3", title: "Home", sourceId: "i", sourceTitle: "iCloud"},
		]);
		expect(groups.map((g) => g.title)).toEqual(["iCloud", "me@gmail.com"]);
		expect(groups[0]!.rows.map((r) => r.id)).toEqual(["2", "3"]);
	});

	it("puts rows without a source in a trailing Other group", () => {
		const groups = groupCalendarsBySource([
			{id: "1", title: "A"},
			{id: "2", title: "B", sourceId: "x", sourceTitle: "Zed"},
		]);
		expect(groups.map((g) => g.title)).toEqual(["Zed", "Other"]);
	});

	it("disambiguates two accounts with the same name", () => {
		const groups = groupCalendarsBySource([
			{id: "1", title: "A", sourceId: "a", sourceTitle: "Google"},
			{id: "2", title: "B", sourceId: "b", sourceTitle: "Google"},
		]);
		expect(groups.map((g) => g.title).sort()).toEqual(["Google (1)", "Google (2)"]);
	});
});
