import {describe, expect, it} from "vitest";
import {nestReminderItems} from "../nestReminders";

const r = (uuid: string, parent: string | null, due: string | null = "2026-12-18") =>
	({uuid, parent_uuid: parent, due_date: due, completed: false, title: uuid}) as never;
const item = (rem: never) => ({kind: "reminder", reminder: rem, dateIso: "2026-12-18", startMinutes: null}) as never;

describe("nestReminderItems", () => {
	it("nests same-section and undated subtasks under their parent, leaves other-day ones alone", () => {
		const p = r("p", null);
		const a = r("a", "p");
		const u = r("u", "p", null);
		const other = r("o", "p", "2026-12-25");
		const loose = r("l", null);
		const out = nestReminderItems([item(a), item(p), item(loose)], [p, a, u, other, loose]);
		expect(out.map((x) => [(x.item as never as {reminder: {uuid: string}}).reminder.uuid, x.depth])).toEqual([
			["p", 0],
			["a", 1],
			["u", 1],
			["l", 0],
		]);
	});
});
