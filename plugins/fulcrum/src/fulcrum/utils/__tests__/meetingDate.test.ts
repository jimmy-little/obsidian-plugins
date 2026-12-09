import {describe, expect, it} from "vitest";
import {fallbackMeetingDate, meetingDateFromBasename} from "../meetingDate";

describe("meetingDateFromBasename", () => {
	it("reads a compact timestamp prefix", () => {
		expect(meetingDateFromBasename("2024-02-08T1145-TIA Standup")).toBe("2024-02-08T11:45");
	});
	it("reads a date-only prefix", () => {
		expect(meetingDateFromBasename("2024-02-08 Standup")).toBe("2024-02-08");
	});
	it("returns undefined without a date prefix", () => {
		expect(meetingDateFromBasename("Core Library Standup")).toBeUndefined();
	});
});

describe("fallbackMeetingDate", () => {
	it("prefers the legacy time field", () => {
		expect(fallbackMeetingDate("x", "2024-02-08T11:45")).toBe("2024-02-08T11:45");
	});
	it("falls back to the file name", () => {
		expect(fallbackMeetingDate("2023-04-01T0900-Sync", undefined)).toBe("2023-04-01T09:00");
	});
});
