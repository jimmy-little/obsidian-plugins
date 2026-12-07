import {describe, expect, it} from "vitest";
import {
	isDaytimeInTimeZone,
	occurrenceIsPast,
	parseWorldClockSettings,
	sortWorldClocksByLocalTime,
	utcOffsetMinutes,
} from "../worldClocks";

describe("parseWorldClockSettings", () => {
	it("accepts one entry per line as well as commas", () => {
		expect(parseWorldClockSettings("Washington|America/New_York\n\nParis|Europe/Paris\n")).toEqual([
			{label: "Washington", timeZone: "America/New_York"},
			{label: "Paris", timeZone: "Europe/Paris"},
		]);
	});
	it("parses label|zone pairs", () => {
		expect(parseWorldClockSettings("Washington|America/New_York,Paris|Europe/Paris,HOME|")).toEqual([
			{label: "Washington", timeZone: "America/New_York"},
			{label: "Paris", timeZone: "Europe/Paris"},
			{label: "HOME", timeZone: null},
		]);
	});
});

describe("sortWorldClocksByLocalTime", () => {
	it("keeps a zone that has crossed midnight (Paris) after the US zones", () => {
		// 23:30 UTC → 16:30 Pacific, 19:30 Eastern, 01:30 next day in Paris (CEST)
		const now = new Date("2026-09-04T23:30:00Z");
		const sorted = sortWorldClocksByLocalTime(
			[
				{label: "Paris", timeZone: "Europe/Paris"},
				{label: "Washington", timeZone: "America/New_York"},
				{label: "MexicoCity", timeZone: "America/Mexico_City"},
				{label: "Home", timeZone: "America/Los_Angeles"},
			],
			now,
		);
		expect(sorted.map((c) => c.label)).toEqual(["Home", "MexicoCity", "Washington", "Paris"]);
	});

	it("orders west to east", () => {
		// 19:00 UTC → 12:00 Pacific, 15:00 Eastern, 21:00 Paris (CEST)
		const now = new Date("2026-09-04T19:00:00Z");
		const sorted = sortWorldClocksByLocalTime(
			[
				{label: "Washington", timeZone: "America/New_York"},
				{label: "Paris", timeZone: "Europe/Paris"},
				{label: "HOME", timeZone: "America/Los_Angeles"},
			],
			now,
		);
		expect(sorted.map((c) => c.label)).toEqual(["HOME", "Washington", "Paris"]);
	});
});

describe("utcOffsetMinutes", () => {
	it("is DST-aware", () => {
		expect(utcOffsetMinutes(new Date("2026-07-01T12:00:00Z"), "America/New_York")).toBe(-240);
		expect(utcOffsetMinutes(new Date("2026-12-01T12:00:00Z"), "America/New_York")).toBe(-300);
		expect(utcOffsetMinutes(new Date("2026-12-01T12:00:00Z"), "Europe/Paris")).toBe(60);
	});
});

describe("isDaytimeInTimeZone", () => {
	it("treats 7:00–18:59 as day in the given zone", () => {
		const morning = new Date("2026-09-04T11:21:00Z"); // 07:21 in America/New_York (EDT)
		expect(isDaytimeInTimeZone(morning, "America/New_York")).toBe(true);
		const evening = new Date("2026-09-04T23:21:00Z"); // 19:21 in America/New_York
		expect(isDaytimeInTimeZone(evening, "America/New_York")).toBe(false);
	});
});

describe("occurrenceIsPast", () => {
	it("marks a timed block past after it ends", () => {
		const now = new Date("2026-09-04T10:21:00");
		expect(occurrenceIsPast("2026-09-04", 8 * 60 + 35, 30, now)).toBe(true);
		expect(occurrenceIsPast("2026-09-04", 16 * 60 + 55, 30, now)).toBe(false);
	});

	it("does not mark all-day today as past", () => {
		const now = new Date("2026-09-04T10:21:00");
		expect(occurrenceIsPast("2026-09-04", null, null, now)).toBe(false);
	});
});
