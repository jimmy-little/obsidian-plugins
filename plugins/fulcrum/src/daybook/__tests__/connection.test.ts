import {describe, expect, it} from "vitest";
import {daybookConnection, migrateDaybookTokenToSecret} from "../connection";

function store(initial: Record<string, string> = {}) {
	const secrets = {...initial};
	return {
		secrets,
		app: {
			secretStorage: {
				getSecret: (id: string) => secrets[id] ?? null,
				setSecret: (id: string, v: string) => {
					secrets[id] = v;
				},
			},
		},
	};
}

describe("daybookConnection", () => {
	it("needs both a URL and a token secret", () => {
		const {app} = store({"daybook-token": "tok"});
		expect(daybookConnection(app, {daybookServerUrl: "", daybookTokenSecretId: "daybook-token"})).toBeNull();
		expect(daybookConnection(app, {daybookServerUrl: "http://h:8787", daybookTokenSecretId: "other"})).toBeNull();
		expect(daybookConnection({}, {daybookServerUrl: "http://h:8787", daybookTokenSecretId: "daybook-token"})).toBeNull();
	});

	it("trims the trailing slash and falls back to the default secret id", () => {
		const {app} = store({"daybook-token": "tok"});
		expect(daybookConnection(app, {daybookServerUrl: " http://h:8787/ ", daybookTokenSecretId: ""})).toEqual({
			url: "http://h:8787",
			token: "tok",
		});
	});
});

describe("migrateDaybookTokenToSecret", () => {
	it("moves a plain token into an empty secret", () => {
		const {app, secrets} = store();
		expect(migrateDaybookTokenToSecret(app, "daybook-token", " tok ")).toBe("moved");
		expect(secrets["daybook-token"]).toBe("tok");
	});

	it("never overwrites a different secret", () => {
		const {app, secrets} = store({"daybook-token": "other"});
		expect(migrateDaybookTokenToSecret(app, "daybook-token", "tok")).toBe("conflict");
		expect(secrets["daybook-token"]).toBe("other");
	});

	it("reports an identical secret and missing storage", () => {
		expect(migrateDaybookTokenToSecret(store({"daybook-token": "tok"}).app, "daybook-token", "tok")).toBe("already-present");
		expect(migrateDaybookTokenToSecret({}, "daybook-token", "tok")).toBe("no-secret-storage");
		expect(migrateDaybookTokenToSecret(store().app, "daybook-token", "  ")).toBe("none");
	});
});
