import {requestUrl} from "obsidian";
import type {DaybookRangeQuery, DaybookRangeResponse} from "./types";

export interface DaybookClientConfig {
	/** e.g. "http://localhost:8787" — no trailing slash required. */
	serverUrl: string;
	/** Bearer token — same scheme the phone app and widget use. */
	token: string;
}

/** Obsidian's requestUrl has no timeout, so an unreachable host would hang forever. */
const REQUEST_TIMEOUT_MS = 10_000;

function withTimeout<T>(p: Promise<T>, what: string): Promise<T> {
	return new Promise<T>((resolve, reject) => {
		const t = setTimeout(
			() =>
				reject(
					new DaybookRequestError(
						`${what} timed out after ${REQUEST_TIMEOUT_MS / 1000}s — is the server running and reachable from this device (VPN/Tailscale)?`,
					),
				),
			REQUEST_TIMEOUT_MS,
		);
		p.then(
			(v) => {
				clearTimeout(t);
				resolve(v);
			},
			(e) => {
				clearTimeout(t);
				reject(e);
			},
		);
	});
}

export class DaybookConfigError extends Error {}
export class DaybookRequestError extends Error {
	constructor(message: string, readonly status?: number) {
		super(message);
	}
}

function buildQuery(query: DaybookRangeQuery): string {
	const params = new URLSearchParams();
	if (query.from) params.set("from", query.from);
	if (query.to) params.set("to", query.to);
	if (query.kind) params.set("kind", query.kind);
	if (query.domain) params.set("domain", query.domain);
	if (query.project) params.set("project", query.project);
	if (query.tag) params.set("tag", query.tag);
	if (query.q) params.set("q", query.q);
	if (query.cursor) params.set("cursor", query.cursor);
	if (query.limit != null) params.set("limit", String(query.limit));
	if (query.order) params.set("order", query.order);
	return params.toString();
}

/** Thin wrapper over `GET /v1/timeline/range` (docs/notes/unified-timeline-design.md). Read-only; no offline queue. */
export class DaybookClient {
	constructor(private readonly config: DaybookClientConfig) {}

	private base(): string {
		const url = this.config.serverUrl.trim();
		if (!url) throw new DaybookConfigError("Daybook server URL isn't set (Settings → Daybook).");
		return url.replace(/\/+$/, "");
	}

	async fetchRange(query: DaybookRangeQuery = {}): Promise<DaybookRangeResponse> {
		const token = this.config.token.trim();
		if (!token) throw new DaybookConfigError("Daybook server token isn't set (Settings → Daybook).");
		const qs = buildQuery(query);
		const url = `${this.base()}/v1/timeline/range${qs ? `?${qs}` : ""}`;
		let res;
		try {
			res = await withTimeout(
				requestUrl({
					url,
					method: "GET",
					headers: {Authorization: `Bearer ${token}`},
					throw: false,
				}),
				`Daybook request to ${this.base()}`,
			);
		} catch (err) {
			if (err instanceof DaybookRequestError) throw err;
			throw new DaybookRequestError(
				`Couldn't reach the Daybook server at ${this.base()}: ${err instanceof Error ? err.message : String(err)}`,
			);
		}
		if (res.status < 200 || res.status >= 300) {
			const detail = safeJsonError(res.text);
			throw new DaybookRequestError(`Daybook server returned ${res.status}${detail ? `: ${detail}` : ""}`, res.status);
		}
		return res.json as DaybookRangeResponse;
	}

	/** GET /health — no auth required; used by the settings "Test connection" button. */
	async checkHealth(): Promise<boolean> {
		let res;
		try {
			res = await withTimeout(
				requestUrl({url: `${this.base()}/health`, method: "GET", throw: false}),
				`Daybook health check at ${this.base()}`,
			);
		} catch (err) {
			if (err instanceof DaybookRequestError) throw err;
			throw new DaybookRequestError(
				`Couldn't reach the Daybook server at ${this.base()}: ${err instanceof Error ? err.message : String(err)}`,
			);
		}
		return res.status >= 200 && res.status < 300;
	}
}

function safeJsonError(text: string): string | null {
	try {
		const parsed = JSON.parse(text) as {error?: string};
		return typeof parsed.error === "string" ? parsed.error : null;
	} catch {
		return text && text.length <= 300 ? text.trim() : null;
	}
}
