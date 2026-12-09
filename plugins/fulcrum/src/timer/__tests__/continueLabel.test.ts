import {describe, expect, it} from "vitest";
import {continuedLabel} from "../continueLabel";

describe("continuedLabel", () => {
	it("appends the suffix", () => {
		expect(continuedLabel("Aligning MTS and TSS")).toBe("Aligning MTS and TSS, Continued");
	});
	it("does not stack on a continued label", () => {
		expect(continuedLabel("Aligning, Continued")).toBe("Aligning, Continued");
		expect(continuedLabel("Aligning, Continued, Continued ")).toBe("Aligning, Continued");
	});
});
