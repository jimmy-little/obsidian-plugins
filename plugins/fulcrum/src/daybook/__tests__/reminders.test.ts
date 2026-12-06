import {beforeEach, describe, expect, it, vi} from "vitest";

vi.mock("obsidian", () => ({requestUrl: vi.fn()}));

import {requestUrl} from "obsidian";
import {
	buildReminderQuery,
	DaybookRemindersClient,
	DaybookRemindersError,
	describeMirrorAge,
	nestSubtasks,
	type DaybookReminder,
} from "../reminders";
import {filterDaybookReminders, parseReminderQueryConfig} from "../../conduit/reminderFilter";

const mockedRequestUrl = vi.mocked(requestUrl);

function rem(over: Partial<DaybookReminder>): DaybookReminder {
	return {
		uuid: "u", list_uuid: "L", list: "Home", group_uuid: null, section_uuid: null, section: null,
		parent_uuid: null, title: "t", notes: null, url: null, tags: [], priority: null, flagged: false,
		urgent: false, completed: false, completed_at: null, due_at: null, due_date: null, all_day: false,
		recurrence: null, position: 0, modified_at: null, domain: "personal", project: null,
		reminders_url: "x-apple-reminderkit://REMCDReminder/u",
		...over,
	};
}

describe("buildReminderQuery", () => {
	it("defaults to open reminders and a high limit", () => {
		expect(buildReminderQuery({})).toBe("status=open&limit=2000");
	});
	it("joins lists and tags", () => {
		const qs = new URLSearchParams(buildReminderQuery({list: ["A", "B"], tag: ["x", "y"], q: " milk ", flagged: true}));
		expect(qs.get("list")).toBe("A,B");
		expect(qs.get("tag")).toBe("x,y");
		expect(qs.get("q")).toBe("milk");
		expect(qs.get("flagged")).toBe("true");
	});
});

describe("DaybookRemindersClient", () => {
	beforeEach(() => mockedRequestUrl.mockReset());

	it("is null until Daybook is enabled and configured", () => {
		expect(DaybookRemindersClient.fromSettings({daybookEnabled: false, daybookServerUrl: "http://x", daybookToken: "t"})).toBeNull();
		expect(DaybookRemindersClient.fromSettings({daybookEnabled: true, daybookServerUrl: "", daybookToken: "t"})).toBeNull();
		expect(DaybookRemindersClient.fromSettings({daybookEnabled: true, daybookServerUrl: "http://x", daybookToken: "t"})).not.toBeNull();
	});

	it("sends the bearer token and returns rows", async () => {
		mockedRequestUrl.mockResolvedValue({status: 200, json: [rem({})]} as never);
		const rows = await new DaybookRemindersClient("http://h:8787/", "tok").reminders({list: ["L"]});
		expect(rows).toHaveLength(1);
		const call = mockedRequestUrl.mock.calls[0][0] as {url: string; headers: Record<string, string>};
		expect(call.url).toBe("http://h:8787/v1/reminders?list=L&status=open&limit=2000");
		expect(call.headers.Authorization).toBe("Bearer tok");
	});

	it("explains a token without the reminders scope", async () => {
		mockedRequestUrl.mockResolvedValue({status: 403, json: {}} as never);
		await expect(new DaybookRemindersClient("http://h", "t").lists()).rejects.toThrow(/reminders` scope/);
		await expect(new DaybookRemindersClient("http://h", "t").lists()).rejects.toBeInstanceOf(DaybookRemindersError);
	});
});

describe("describeMirrorAge", () => {
	it("says when nothing has synced", () => {
		expect(describeMirrorAge(null)).toEqual({text: "Reminders haven't synced to Daybook yet", stale: true});
	});
	it("is fresh within the bridge's 15-minute cycle", () => {
		expect(describeMirrorAge({synced_at: "x", ok: true, age_s: 300})).toEqual({text: "Synced 5 min ago", stale: false});
	});
	it("is stale after 45 minutes or a failed attempt", () => {
		expect(describeMirrorAge({synced_at: "x", ok: true, age_s: 3 * 3600}).stale).toBe(true);
		const failed = describeMirrorAge({synced_at: "x", ok: false, error: "remctl exit 1", age_s: 30});
		expect(failed.stale).toBe(true);
		expect(failed.text).toContain("remctl exit 1");
	});
});

describe("nestSubtasks", () => {
	it("puts subtasks under their parent, in order", () => {
		const rows = [rem({uuid: "c", parent_uuid: "a"}), rem({uuid: "a"}), rem({uuid: "b"})];
		expect(nestSubtasks(rows).map((x) => `${x.row.uuid}${x.depth}`)).toEqual(["a0", "c1", "b0"]);
	});
	it("shows a subtask on its own when its parent was filtered out", () => {
		expect(nestSubtasks([rem({uuid: "c", parent_uuid: "gone"})]).map((x) => x.depth)).toEqual([0]);
	});
});

describe("fulcrum-reminders config on Daybook rows", () => {
	it("parses the new keys", () => {
		const c = parseReminderQueryConfig("project: [[Kitchen Remodel]]\nsection: Phase 1\nflagged: yes\ncompleted: all")!;
		expect(c.project).toBe("Kitchen Remodel");
		expect(c.section).toBe("Phase 1");
		expect(c.flagged).toBe(true);
		expect(c.includeCompleted).toBe(true);
		expect(c.completed).toBeUndefined();
	});

	it("filters by section, any-of tags and list name, keeping Reminders' order", () => {
		const rows = [
			rem({uuid: "1", section: "Phase 1", tags: ["a"]}),
			rem({uuid: "2", section: "Phase 2", tags: ["a"]}),
			rem({uuid: "3", section: "Phase 1", tags: ["b"]}),
			rem({uuid: "4", section: "Phase 1", tags: ["a"], list: "Other"}),
		];
		const c = parseReminderQueryConfig("section: phase 1\ntags: #a\nlist: home")!;
		expect(filterDaybookReminders(rows, c).map((r) => r.uuid)).toEqual(["1"]);
	});

	it("sorts by due date when filtering on due", () => {
		const rows = [rem({uuid: "late", due_date: "2001-01-03"}), rem({uuid: "early", due_date: "2001-01-01"}), rem({uuid: "none"})];
		const c = parseReminderQueryConfig("due: overdue")!;
		expect(filterDaybookReminders(rows, c).map((r) => r.uuid)).toEqual(["early", "late"]);
	});
});
