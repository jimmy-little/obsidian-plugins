import {describe, expect, it} from "vitest";
import {ghostOccurrences, parseRecurrence, simpleRecurrence} from "../reminderRecurrence";
import type {DaybookReminder} from "../reminders";

const rem = (extra: Partial<DaybookReminder>) =>
	({uuid: "u", completed: false, all_day: true, due_at: null, due_date: "2026-12-31", recurrence: {frequency: "weekly", interval: 1}, ...extra}) as DaybookReminder;

describe("simpleRecurrence", () => {
	it("accepts plain frequency/interval rules", () => {
		expect(simpleRecurrence({frequency: "weekly", interval: 1})).toEqual({frequency: "weekly", interval: 1});
		expect(simpleRecurrence({frequency: "Daily"})).toEqual({frequency: "daily", interval: 1});
	});
	it("rejects rules with anything else", () => {
		expect(simpleRecurrence({frequency: "weekly", interval: 1, daysOfWeek: [1]})).toBeNull();
		expect(parseRecurrence({frequency: "weekly", interval: 1, endDate: "2027-01-01"})).toBeNull();
		expect(simpleRecurrence({frequency: "hourly"})).toBeNull();
		expect(simpleRecurrence(null)).toBeNull();
	});
});

describe("ghostOccurrences", () => {
	it("steps weekly", () => {
		const g = ghostOccurrences(rem({}), "2027-01-20");
		expect(g.map((x) => x.due_date)).toEqual(["2027-01-07", "2027-01-14"]);
		expect(g.every((x) => x.ghost && x.uuid.startsWith("u@"))).toBe(true);
	});
	it("honours the interval", () => {
		const g = ghostOccurrences(rem({recurrence: {frequency: "daily", interval: 3}, due_date: "2026-12-08"}), "2026-12-16");
		expect(g.map((x) => x.due_date)).toEqual(["2026-12-11", "2026-12-14"]);
	});
	it("clamps month ends", () => {
		const g = ghostOccurrences(rem({recurrence: {frequency: "monthly", interval: 1}, due_date: "2027-01-31"}), "2027-03-31");
		expect(g.map((x) => x.due_date)).toEqual(["2027-02-28", "2027-03-31"]);
	});
	it("skips completed, ghost, unsupported and undated reminders", () => {
		expect(ghostOccurrences(rem({completed: true}), "2030-01-01")).toEqual([]);
		expect(ghostOccurrences(rem({recurrence: {frequency: "weekly", interval: 1, endDate: "2027-01-01"}}), "2030-01-01")).toEqual([]);
		expect(ghostOccurrences(rem({due_date: null}), "2030-01-01")).toEqual([]);
	});

	// Formats as stored by remctl (EventKit weekdays: 1 = Sunday).
	it("weekly on several weekdays (Mon, Wed, Fri)", () => {
		const r = rem({
			due_date: "2026-12-21", // Monday
			recurrence: {frequency: "weekly", interval: 1, daysOfWeek: [2, 4, 6], daysOfWeekDetailed: [{weekNumber: 0, dayOfTheWeek: 2}, {weekNumber: 0, dayOfTheWeek: 4}, {weekNumber: 0, dayOfTheWeek: 6}]},
		});
		expect(ghostOccurrences(r, "2026-12-28").map((x) => x.due_date)).toEqual(["2026-12-23", "2026-12-25", "2026-12-28"]);
	});

	it("every other week on Tuesday skips the off weeks", () => {
		const r = rem({
			due_date: "2026-12-22", // Tuesday
			recurrence: {frequency: "weekly", interval: 2, daysOfWeek: [3], daysOfWeekDetailed: [{weekNumber: 0, dayOfTheWeek: 3}]},
		});
		expect(ghostOccurrences(r, "2027-01-20").map((x) => x.due_date)).toEqual(["2027-01-05", "2027-01-19"]);
	});

	it("monthly on days of the month", () => {
		const r = rem({due_date: "2026-12-15", recurrence: {frequency: "monthly", interval: 1, daysOfMonth: [1, 15]}});
		expect(ghostOccurrences(r, "2027-02-02").map((x) => x.due_date)).toEqual(["2027-01-01", "2027-01-15", "2027-02-01"]);
	});

	it("monthly on the 4th Friday and on the last Friday", () => {
		const fourth = rem({due_date: "2026-12-25", recurrence: {frequency: "monthly", interval: 1, daysOfWeek: [6], daysOfWeekDetailed: [{weekNumber: 4, dayOfTheWeek: 6}]}});
		expect(ghostOccurrences(fourth, "2027-02-28").map((x) => x.due_date)).toEqual(["2027-01-22", "2027-02-26"]);
		const last = rem({due_date: "2026-12-25", recurrence: {frequency: "monthly", interval: 1, daysOfWeek: [6], daysOfWeekDetailed: [{weekNumber: -1, dayOfTheWeek: 6}]}});
		expect(ghostOccurrences(last, "2027-02-28").map((x) => x.due_date)).toEqual(["2027-01-29", "2027-02-26"]);
	});

	it("every 3 months steps by quarter", () => {
		const r = rem({due_date: "2026-12-20", recurrence: {frequency: "monthly", interval: 3}});
		expect(ghostOccurrences(r, "2027-10-01").map((x) => x.due_date)).toEqual(["2027-03-20", "2027-06-20", "2027-09-20"]);
	});
});
