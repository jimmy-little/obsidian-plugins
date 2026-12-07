import {describe, expect, it} from "vitest";
import {layoutOverlaps} from "../overlapLayout";

describe("layoutOverlaps", () => {
	it("gives a lone event the full width", () => {
		const m = layoutOverlaps([{key: "a", startMinutes: 60, durationMinutes: 60}]);
		expect(m.get("a")).toEqual({lane: 0, lanes: 1});
	});
	it("puts simultaneous events in separate lanes", () => {
		const m = layoutOverlaps([
			{key: "a", startMinutes: 60, durationMinutes: 60},
			{key: "b", startMinutes: 60, durationMinutes: 60},
			{key: "c", startMinutes: 90, durationMinutes: 30},
		]);
		expect(m.get("a")!.lanes).toBe(3);
		expect(new Set([m.get("a")!.lane, m.get("b")!.lane, m.get("c")!.lane]).size).toBe(3);
	});
	it("reuses a lane once an earlier event ends, within the same cluster", () => {
		const m = layoutOverlaps([
			{key: "long", startMinutes: 0, durationMinutes: 120},
			{key: "s1", startMinutes: 0, durationMinutes: 30},
			{key: "s2", startMinutes: 60, durationMinutes: 30},
		]);
		expect(m.get("long")).toEqual({lane: 0, lanes: 2});
		expect(m.get("s1")).toEqual({lane: 1, lanes: 2});
		expect(m.get("s2")).toEqual({lane: 1, lanes: 2});
	});
	it("separates clusters that don't touch", () => {
		const m = layoutOverlaps([
			{key: "a", startMinutes: 0, durationMinutes: 30},
			{key: "b", startMinutes: 0, durationMinutes: 30},
			{key: "c", startMinutes: 300, durationMinutes: 30},
		]);
		expect(m.get("a")!.lanes).toBe(2);
		expect(m.get("c")).toEqual({lane: 0, lanes: 1});
	});
	it("treats very short events as taking minimum room", () => {
		const m = layoutOverlaps([
			{key: "a", startMinutes: 0, durationMinutes: 5},
			{key: "b", startMinutes: 10, durationMinutes: 5},
		]);
		expect(m.get("a")!.lanes).toBe(2);
	});
});
