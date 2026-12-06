import {describe, expect, it} from "vitest";
import {applyWikilinkCompletion, findWikilinkTrigger} from "../wikilinkTrigger";

describe("findWikilinkTrigger", () => {
	it("detects an open [[ before the caret", () => {
		expect(findWikilinkTrigger("see [[Pro", 9)).toEqual({start: 4, query: "Pro", end: 9});
	});
	it("returns null once the link is closed or has no [[", () => {
		expect(findWikilinkTrigger("see [[Pro]] more", 16)).toBeNull();
		expect(findWikilinkTrigger("plain text", 5)).toBeNull();
	});
	it("stops at pipe, heading and newline", () => {
		expect(findWikilinkTrigger("[[a|b", 5)).toBeNull();
		expect(findWikilinkTrigger("[[a#b", 5)).toBeNull();
		expect(findWikilinkTrigger("[[a\nb", 5)).toBeNull();
	});
	it("consumes an existing closing ]] after the caret", () => {
		expect(findWikilinkTrigger("[[ab]]", 4)).toEqual({start: 0, query: "ab", end: 6});
	});
});

describe("applyWikilinkCompletion", () => {
	it("replaces the typed query with a full link and moves the caret after it", () => {
		const t = findWikilinkTrigger("x [[Pro and more", 7)!;
		expect(applyWikilinkCompletion("x [[Pro and more", t, "Project A")).toEqual({
			value: "x [[Project A]] and more",
			caret: 15,
		});
	});
	it("does not duplicate an existing ]]", () => {
		const t = findWikilinkTrigger("[[ab]]", 4)!;
		expect(applyWikilinkCompletion("[[ab]]", t, "abc").value).toBe("[[abc]]");
	});
});
