import type {LabelledTimerTarget} from "../timer/labelledTimer";
import type {IndexedTask} from "./types";
import {taskDisplayTitle} from "./utils/inlineTasks";

export interface TaskTimerTarget extends LabelledTimerTarget {
	/** Inline tasks share a note with other things, so the running entry is matched by title. */
	matchByLabel: boolean;
}

/**
 * Where a task's time is logged. A task note tracks on itself. An inline task has no note of its own: its
 * time goes on its project's note (counting toward the project), or on the note it lives in when it has no
 * project, labelled with the task title. The project is only merged into frontmatter on the project note,
 * never into a note that merely contains the task.
 */
export function taskTimerTarget(
	task: Pick<IndexedTask, "source" | "title" | "file" | "projectFile">,
): TaskTimerTarget {
	const projectName = task.projectFile?.basename.replace(/\.md$/i, "") ?? null;
	if (task.source !== "inline") {
		return {path: task.file.path, projectName, title: task.title, matchByLabel: false};
	}
	return {
		path: task.projectFile?.path ?? task.file.path,
		projectName: task.projectFile ? projectName : null,
		title: taskDisplayTitle(task),
		matchByLabel: true,
	};
}
