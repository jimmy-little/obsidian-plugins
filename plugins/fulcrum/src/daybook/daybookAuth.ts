import type {App} from "obsidian";

/** Default id of the Obsidian secret (Settings → Secrets) that holds the Daybook API token. */
export const DEFAULT_DAYBOOK_TOKEN_SECRET_ID = "daybook-token";

type SecretStorageLike = {
	getSecret(id: string): string | null;
	setSecret?(id: string, value: string): void;
};

function secretStorage(app: App): SecretStorageLike | undefined {
	return (app as App & {secretStorage?: SecretStorageLike}).secretStorage;
}

export function hasSecretStorage(app: App): boolean {
	return !!secretStorage(app);
}

export function daybookSecretId(settings: {daybookTokenSecretId?: string}): string {
	return settings.daybookTokenSecretId?.trim() || DEFAULT_DAYBOOK_TOKEN_SECRET_ID;
}

/** The Daybook API token from Obsidian's secret storage ("" when unset or unsupported). */
export function readDaybookToken(app: App, settings: {daybookTokenSecretId?: string}): string {
	return secretStorage(app)?.getSecret(daybookSecretId(settings))?.trim() ?? "";
}

/**
 * One-time move of a token that an earlier build kept as plaintext in data.json into the
 * secret store. Returns true when the legacy value should be cleared from settings.
 */
export function migrateLegacyDaybookToken(
	app: App,
	settings: {daybookTokenSecretId?: string},
	legacyToken: unknown,
): boolean {
	if (typeof legacyToken !== "string" || !legacyToken.trim()) return false;
	const store = secretStorage(app);
	if (!store?.setSecret) return false;
	const id = daybookSecretId(settings);
	if (!store.getSecret(id)) store.setSecret(id, legacyToken.trim());
	return true;
}
