import {describe, expect, it} from "vitest";
import {statusChipTone, typeChipTone} from "../activityChipTone";

describe("statusChipTone", () => {
	it("maps common status words regardless of case and punctuation", () => {
		expect(statusChipTone("OPEN")).toBe("open");
		expect(statusChipTone("to-do")).toBe("open");
		expect(statusChipTone("Blocked")).toBe("blocked");
		expect(statusChipTone("DONE")).toBe("done");
		expect(statusChipTone("completed")).toBe("done");
		expect(statusChipTone("in-progress")).toBe("progress");
		expect(statusChipTone("In Progress")).toBe("progress");
	});
	it("leaves custom statuses uncoloured", () => {
		expect(statusChipTone("needs review")).toBeNull();
		expect(statusChipTone("")).toBeNull();
	});
});

describe("typeChipTone", () => {
	it("colours only meetings", () => {
		expect(typeChipTone("Meeting")).toBe("meeting");
		expect(typeChipTone("Note")).toBeNull();
	});
});
