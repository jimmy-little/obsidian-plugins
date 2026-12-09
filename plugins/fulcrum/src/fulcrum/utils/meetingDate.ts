/**
 * When a meeting note has no date in its configured frontmatter field (older notes use `time:` or only carry
 * the date in the file name), recover it so the Activity feed doesn't fall back to the file's mtime, which any
 * bulk edit resets. Pure.
 */

/** `2024-02-08T1145-TIA Standup` -> `2024-02-08T11:45`; `2024-02-08 Standup` -> `2024-02-08`. */
export function meetingDateFromBasename(basename: string): string | undefined {
	const m = basename.match(/^(\d{4}-\d{2}-\d{2})(?:T(\d{2}):?(\d{2}))?(?!\d)/);
	if (!m) return undefined;
	return m[2] ? `${m[1]}T${m[2]}:${m[3]}` : m[1];
}

/** Frontmatter `time` (legacy), then the file name. */
export function fallbackMeetingDate(basename: string, legacyTime: string | undefined): string | undefined {
	const t = legacyTime?.trim();
	if (t && /^\d{4}-\d{2}-\d{2}/.test(t)) return t;
	return meetingDateFromBasename(basename);
}
