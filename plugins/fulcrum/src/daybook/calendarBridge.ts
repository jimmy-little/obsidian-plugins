import {execFile} from "child_process";
import {existsSync} from "fs";
import {join} from "path";
import {Platform} from "obsidian";
import type FulcrumPlugin from "../main";
import type {DaybookCalendarEventsResult, DaybookCalendarStatus} from "./types";

/**
 * `daybook-cal`, the Swift EventKit CLI spiked in Daybook's `spikes/calendar-bridge/` (see
 * `handoff.md` and `README.md` there). Installed next to `main.js` in this plugin's own vault
 * folder — a separate binary, never bundled into the JS build — exactly like the spike's throwaway
 * plugin (`spikes/calendar-bridge/plugin/main.js`) resolves it, and exactly like the existing
 * `fulcrum-bridge` daemon is a separate build+install step from this plugin's own `npm run build`.
 *
 * Calendar access is desktop-only (no EventKit on iOS); every exported function is a no-op on mobile.
 *
 * Note on the OTHER existing bridge in this repo (`plugins/fulcrum-bridge`, a long-running HTTP
 * daemon on :9247): its `/events` route returns `EKEvent.eventIdentifier`, not
 * `calendarItemExternalIdentifier`, and has no `occurrence`/`recurring` fields. The unified-timeline
 * design's meeting-matching rule explicitly needs the external identifier (stable across every
 * occurrence of a recurring series) plus `occurrenceDate`, so that bridge's `/events` can't stand in
 * for `daybook-cal` here — this was checked, not assumed.
 */

const BINARY_NAME = "daybook-cal";

export function daybookCalPath(plugin: FulcrumPlugin): string {
	const base = (plugin.app.vault.adapter as unknown as {getBasePath: () => string}).getBasePath();
	return join(base, plugin.app.vault.configDir, "plugins", plugin.manifest.id, BINARY_NAME);
}

export function daybookCalAvailable(plugin: FulcrumPlugin): boolean {
	return Platform.isDesktopApp && existsSync(daybookCalPath(plugin));
}

function run(bin: string, args: string[]): Promise<{code: number; stdout: string; stderr: string}> {
	return new Promise((resolve) => {
		execFile(bin, args, {timeout: 90_000, maxBuffer: 8 * 1024 * 1024}, (err, stdout, stderr) => {
			resolve({code: err ? ((err as NodeJS.ErrnoException).code as unknown as number) ?? 1 : 0, stdout, stderr});
		});
	});
}

export class DaybookCalendarBridgeError extends Error {}

/** `daybook-cal status` — authorization state, without triggering the permission prompt. */
export async function daybookCalStatus(plugin: FulcrumPlugin): Promise<DaybookCalendarStatus> {
	if (!Platform.isDesktopApp) return "unknown";
	if (!daybookCalAvailable(plugin)) throw new DaybookCalendarBridgeError(`${BINARY_NAME} isn't installed next to Fulcrum. See spikes/calendar-bridge/install.sh in the Daybook repo.`);
	const {stdout, stderr} = await run(daybookCalPath(plugin), ["status"]);
	try {
		return (JSON.parse(stdout).status as DaybookCalendarStatus) ?? "unknown";
	} catch {
		throw new DaybookCalendarBridgeError(stderr.trim() || "daybook-cal status returned unparseable output.");
	}
}

/**
 * `daybook-cal events [--from X] [--to Y]`. May block up to ~60s the first time, waiting on the
 * macOS Calendar permission prompt (the CLI itself waits; this just mirrors that timeout).
 */
export async function daybookCalEvents(
	plugin: FulcrumPlugin,
	range?: {from?: string; to?: string},
): Promise<DaybookCalendarEventsResult> {
	if (!Platform.isDesktopApp) throw new DaybookCalendarBridgeError("Calendar access needs the desktop app.");
	if (!daybookCalAvailable(plugin)) throw new DaybookCalendarBridgeError(`${BINARY_NAME} isn't installed next to Fulcrum. See spikes/calendar-bridge/install.sh in the Daybook repo.`);
	const args = ["events"];
	if (range?.from) args.push("--from", range.from);
	if (range?.to) args.push("--to", range.to);
	const {stdout, stderr} = await run(daybookCalPath(plugin), args);
	let parsed: unknown;
	try {
		parsed = JSON.parse(stdout);
	} catch {
		throw new DaybookCalendarBridgeError(stderr.trim() || "daybook-cal events returned unparseable output.");
	}
	if (parsed && typeof parsed === "object" && "error" in parsed) {
		throw new DaybookCalendarBridgeError(String((parsed as {error: unknown}).error));
	}
	return parsed as DaybookCalendarEventsResult;
}
