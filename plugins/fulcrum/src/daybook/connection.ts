import type {App} from "obsidian";

/** Default id of the Obsidian secret (Settings → Secrets) that holds the Daybook API token. */
export const DEFAULT_DAYBOOK_TOKEN_SECRET_ID = "daybook-token";

export interface DaybookConnectionSettings {
	daybookServerUrl: string;
	daybookTokenSecretId: string;
}

export interface DaybookConnection {
	/** Server base URL without a trailing slash. */
	url: string;
	token: string;
}

type SecretReader = {secretStorage?: {getSecret(id: string): string | null}};

/**
 * The one Daybook server connection shared by every Fulcrum feature (reminder blocks, timers, Today).
 * The URL is a synced setting; the token stays in this device's Obsidian secret storage, never in
 * data.json (which iCloud syncs in plain text). Null when either is missing.
 */
export function daybookConnection(app: App | SecretReader, settings: DaybookConnectionSettings): DaybookConnection | null {
	const url = settings.daybookServerUrl.trim().replace(/\/+$/, "");
	if (!url) return null;
	const secretId = settings.daybookTokenSecretId.trim() || DEFAULT_DAYBOOK_TOKEN_SECRET_ID;
	const token = (app as SecretReader).secretStorage?.getSecret(secretId)?.trim() ?? "";
	return token ? {url, token} : null;
}

export type DaybookTokenMigration = "none" | "moved" | "already-present" | "conflict" | "no-secret-storage";

/**
 * One-time move of a plain-text token (the old Integrations `daybookToken` setting) into secret
 * storage. Never overwrites a different existing secret; the caller keeps the plain-text value
 * unless the result is "moved" or "already-present".
 */
export function migrateDaybookTokenToSecret(
	app: App | {secretStorage?: {getSecret(id: string): string | null; setSecret(id: string, secret: string): void}},
	secretId: string,
	plainToken: string,
): DaybookTokenMigration {
	const token = plainToken.trim();
	if (!token) return "none";
	const storage = (app as {secretStorage?: {getSecret(id: string): string | null; setSecret(id: string, secret: string): void}})
		.secretStorage;
	if (!storage) return "no-secret-storage";
	const id = secretId.trim() || DEFAULT_DAYBOOK_TOKEN_SECRET_ID;
	const existing = storage.getSecret(id)?.trim() ?? "";
	if (existing === token) return "already-present";
	if (existing) return "conflict";
	storage.setSecret(id, token);
	return "moved";
}
