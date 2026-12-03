import {beforeEach, describe, expect, it, vi} from "vitest";

vi.mock("obsidian", () => ({
	requestUrl: vi.fn(),
}));

import {requestUrl} from "obsidian";
import {DaybookClient, DaybookConfigError, DaybookRequestError} from "../client";

const mockedRequestUrl = vi.mocked(requestUrl);

beforeEach(() => {
	mockedRequestUrl.mockReset();
});

describe("DaybookClient.fetchRange", () => {
	it("builds the query string, sends the bearer token, and returns the parsed body", async () => {
		mockedRequestUrl.mockResolvedValue({
			status: 200,
			headers: {},
			text: "",
			json: {items: [], next_cursor: null},
			arrayBuffer: new ArrayBuffer(0),
		});
		const client = new DaybookClient({serverUrl: "http://localhost:8787/", token: "secret"});
		const result = await client.fetchRange({from: "2026-11-01", to: "2026-11-30", kind: "task,tally", limit: 10});

		expect(result).toEqual({items: [], next_cursor: null});
		expect(mockedRequestUrl).toHaveBeenCalledTimes(1);
		const call = mockedRequestUrl.mock.calls[0][0] as {url: string; headers?: Record<string, string>};
		expect(call.url).toBe(
			"http://localhost:8787/v1/timeline/range?from=2026-11-01&to=2026-11-30&kind=task%2Ctally&limit=10",
		);
		expect(call.headers?.Authorization).toBe("Bearer secret");
	});

	it("throws DaybookConfigError when the server URL is blank", async () => {
		const client = new DaybookClient({serverUrl: "", token: "secret"});
		await expect(client.fetchRange()).rejects.toBeInstanceOf(DaybookConfigError);
		expect(mockedRequestUrl).not.toHaveBeenCalled();
	});

	it("throws DaybookConfigError when the token is blank", async () => {
		const client = new DaybookClient({serverUrl: "http://localhost:8787", token: ""});
		await expect(client.fetchRange()).rejects.toBeInstanceOf(DaybookConfigError);
		expect(mockedRequestUrl).not.toHaveBeenCalled();
	});

	it("throws DaybookRequestError with the status on a non-2xx response", async () => {
		mockedRequestUrl.mockResolvedValue({
			status: 401,
			headers: {},
			text: JSON.stringify({error: "unauthorized"}),
			json: {error: "unauthorized"},
			arrayBuffer: new ArrayBuffer(0),
		});
		const client = new DaybookClient({serverUrl: "http://localhost:8787", token: "wrong"});
		const err = await client.fetchRange().catch((e) => e);
		expect(err).toBeInstanceOf(DaybookRequestError);
		expect((err as DaybookRequestError).status).toBe(401);
		expect((err as DaybookRequestError).message).toContain("unauthorized");
	});
});
