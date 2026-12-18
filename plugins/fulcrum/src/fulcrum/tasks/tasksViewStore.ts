import {writable} from "svelte/store";

/** Scroll/focus target in center day grouping */
export const tasksViewFocusedIso = writable<string | null>(null);

/** Selected task row key (calendarTaskDragKey) */
export const tasksViewSelectedKey = writable<string | null>(null);

/** Live title filter for the Tasks page (applies to the list and the day strip). */
export const tasksViewSearch = writable<string>("");

/** Bump to make the Tasks page reload its reminders (e.g. after one is moved to another list). */
export const tasksViewRemindersRefresh = writable<number>(0);
