<script lang="ts">
	import {projectTrackedMinutesWithTimeEntries} from "../fulcrum/utils/timeSegmentCalendar";
	import {Notice, TFile} from "obsidian";
	import {applyProjectStatusChange, defaultApplyStatusOptions, getProjectStatusOptions} from "../fulcrum/projectStatusApply";
	import {setIcon} from "obsidian";
	import {onMount} from "svelte";

	function bannerBtnIcon(el: HTMLElement, icon: string): { update: (next: string) => void } {
		setIcon(el, icon);
		return {
			update(next: string) {
				el.empty();
				setIcon(el, next);
			},
		};
	}

	/** Project-page header activity bar graph: one bar per day over `daysBack` days, height ~ that day's activity count. */
	function activityBarGraph(node: HTMLElement, params: {timestamps: number[]; accentColor: string}) {
		const daysBack = 180;
		function render(): void {
			node.replaceChildren();
			const counts = countsFromTimestamps(params.timestamps);
			const today = startOfLocalDay(new Date());
			const dayCounts: number[] = [];
			let max = 1;
			for (let i = daysBack - 1; i >= 0; i--) {
				const n = counts.get(toISODateLocal(addDays(today, -i))) ?? 0;
				dayCounts.push(n);
				if (n > max) max = n;
			}
			const frag = document.createDocumentFragment();
			for (const n of dayCounts) {
				const bar = document.createElement("div");
				bar.className = "fulcrum-activity-bars__bar";
				const ratio = n / max;
				bar.style.height = n === 0 ? "8%" : `${Math.max(14, Math.round(ratio * 100))}%`;
				bar.style.background = params.accentColor;
				bar.style.opacity = n === 0 ? "0.22" : String(0.4 + ratio * 0.6);
				if (n > 0) bar.title = `${n} update${n === 1 ? "" : "s"}`;
				frag.appendChild(bar);
			}
			node.appendChild(frag);
		}
		render();
		return {
			update(p: typeof params) {
				params = p;
				render();
			},
			destroy() {
				node.replaceChildren();
			},
		};
	}
	import type {FulcrumHost} from "../fulcrum/pluginBridge";
	import {indexRevision, reminderRevision, settingsRevision, timerRevision} from "../fulcrum/stores";
	import {loadProjectReminderTotals} from "../daybook/openReminderCounts";
	import {isDoneStatus, parseDoneStatusSet, parseList} from "../fulcrum/settingsDefaults";
	import type {AtomicNoteRow, ProjectRollup} from "../fulcrum/types";
	import {
		daysSinceCalendar,
		daysUntilCalendar,
		formatShortMonthDay,
		formatTrackedMinutesShort,
		urgencyColorForDays,
	} from "../fulcrum/utils/dates";
	import {
		buildActivityRowModels,
		buildNextUpSegments,
		collectProjectActivityTimestamps,
		leadingTimelineEmojiFromNoteType,
		sortMsForMeeting,
		sortMsForAtomicNote,
	} from "../fulcrum/utils/projectActivity";
	import {addDays, countsFromTimestamps, startOfLocalDay, toISODateLocal} from "@obsidian-suite/heatmap";
	import {preferLightForegroundOnAccentCss} from "../fulcrum/utils/projectVisual";
	import type {ProjectLogActivityEntry} from "../fulcrum/projectNote";
	import {loadActivityFeedPreviews} from "../fulcrum/loadActivityFeedPreviews";
	import ActivityRow from "./ActivityRow.svelte";
	import DashboardActivityFeed from "./DashboardActivityFeed.svelte";
	import {wikilinkSuggest} from "../fulcrum/textareaWikilinkSuggest";
	import NextUpMeetingCard from "./NextUpMeetingCard.svelte";
	import NoteCard from "./NoteCard.svelte";
	import TaskCard from "./TaskCard.svelte";
	import TaskListPanel from "./TaskListPanel.svelte";
	import KanbanMain from "./KanbanMain.svelte";
	import CalendarMain from "./CalendarMain.svelte";
	import GanttMain from "./GanttMain.svelte";
	import ProjectFilesTab from "./ProjectFilesTab.svelte";
	import ProjectPageSections from "./ProjectPageSections.svelte";
	import PersonCard from "./PersonCard.svelte";
	import QuickNoteSubmitButton from "./QuickNoteSubmitButton.svelte";
	import type {QuickNoteSubmitAction} from "./QuickNoteSubmitButton.svelte";
	import ProjectActiveTimers from "./ProjectActiveTimers.svelte";
	import ProjectHeaderActiveTimers from "./ProjectHeaderActiveTimers.svelte";
	import {showFulcrumProjectCardContextMenu} from "../fulcrum/projectCardContextMenu";
	import {readProjectRemindersOpenLink} from "../conduit/mapping";
	import ProjectLinkPill from "./ProjectLinkPill.svelte";

	type ProjectSummaryTab =
		| "overview"
		| "meetings"
		| "tasks"
		| "notes"
		| "board"
		| "timeline"
		| "calendar"
		| "files";
	const PROJECT_TABS: {id: ProjectSummaryTab; label: string}[] = [
		{id: "overview", label: "Overview"},
		{id: "meetings", label: "Meetings"},
		{id: "tasks", label: "Tasks"},
		{id: "notes", label: "Notes"},
		{id: "board", label: "Board"},
		{id: "timeline", label: "Timeline"},
		{id: "calendar", label: "Calendar"},
		{id: "files", label: "Files"},
	];
	const PROJECT_TAB_LS = "fulcrum-project-summary-tab";

	export let plugin: FulcrumHost;
	export let projectPath: string;
	export let hoverParentLeaf: WorkspaceLeaf | undefined = undefined;
	/** When set, show a back control (Project Manager shell exit or standalone “home”). */
	export let onBackFromProject: (() => void) | undefined = undefined;
	export let backTargetLabel = "Dashboard";

	let rollup: ProjectRollup | null = null;
	let rollupLoadId = 0;

	function takeRollupLoadId(): number {
		rollupLoadId += 1;
		return rollupLoadId;
	}
	let rollupMissing = false;
	let rollupLoadError = false;

	// Clear immediately when switching projects (do not read `rollup` in the load
	// block below — that would re-run on every assignment and infinite-loop).
	$: {
		void projectPath;
		rollup = null;
		rollupMissing = false;
		rollupLoadError = false;
	}

	$: rev = $indexRevision;
	$: {
		void rev;
		void projectPath;
		if (!plugin.vaultIndex.resolveProjectByPath(projectPath)) {
			rollupMissing = true;
			rollup = null;
			rollupLoadError = false;
		} else {
			rollupMissing = false;
			rollupLoadError = false;
			const id = takeRollupLoadId();
			void plugin.vaultIndex
				.getProjectRollup(projectPath, plugin.settings)
				.then((r) => {
					if (id !== rollupLoadId) return;
					rollup = r;
					rollupLoadError = r == null;
				})
				.catch((err) => {
					if (id !== rollupLoadId) return;
					console.error("Fulcrum: failed to load project", projectPath, err);
					rollup = null;
					rollupLoadError = true;
				});
		}
	}

	let logEntries: ProjectLogActivityEntry[] = [];
	let logBusy = false;
	let logDraft = "";

	$: sRev = $settingsRevision;
	$: quickNoteThemes = (void sRev, plugin.settings.quickNoteThemes ?? []);

	// Header creation buttons: same gates + host calls as showFulcrumProjectCardContextMenu's
	// "New note from template" / "New task" / "New task note" items, just promoted to visible buttons.
	$: canNewNoteFromTemplate = (void sRev, Boolean(plugin.settings.projectNewNoteTemplatePath?.trim()));
	$: canNewInlineTask =
		(void sRev, plugin.settings.taskSourceMode === "obsidianTasks" || plugin.settings.taskSourceMode === "both");
	$: canNewTaskNote =
		(void sRev, plugin.settings.taskSourceMode === "taskNotes" || plugin.settings.taskSourceMode === "both");

	async function loadLogActivity(): Promise<void> {
		logEntries = await plugin.loadProjectLogActivity(projectPath);
	}

	$: {
		void rev;
		void projectPath;
		void loadLogActivity();
	}

	$: doneTask = parseDoneStatusSet(plugin.settings.taskDoneStatuses);

	$: daysSinceReview = rollup
		? daysSinceCalendar(rollup.pageMeta.lastReviewed)
		: null;
	$: daysReview = rollup ? daysUntilCalendar(rollup.pageMeta.nextReview) : null;
	$: colorReview = urgencyColorForDays(daysReview);

	function openPath(path: string): void {
		plugin.openLinkedNoteFromFulcrum(path, hoverParentLeaf);
	}

	function openPersonPath(path: string): void {
		const f = plugin.app.vault.getAbstractFileByPath(path);
		if (f instanceof TFile) void plugin.openPersonFile(f);
	}

	function openRelatedProject(path: string): void {
		void plugin.openProjectSummary(path);
	}

	function noteChipsNext(n: AtomicNoteRow): import("../fulcrum/utils/projectActivity").ActivityChip[] {
		const c: import("../fulcrum/utils/projectActivity").ActivityChip[] = [];
		if (n.dateDisplay) c.push({kind: "date", label: n.dateDisplay});
		if (n.noteType) c.push({kind: "type", label: n.noteType.replace(/\[\[(?:[^\]|]+\|)?([^\]]+)\]\]/g, "$1")});
		for (const t of n.tags) c.push({kind: "tag", label: `#${t}`});
		if (n.trackedMinutes > 0) c.push({kind: "tracked", label: formatTrackedMinutesShort(n.trackedMinutes)});
		if (n.priority) c.push({kind: "misc", label: n.priority});
		return c;
	}

	const JIRA_TICKET_RE = /^[A-Z][A-Z0-9]+-\d+$/i;

	function jiraTicketLabel(raw: string): string {
		const t = raw.trim();
		if (/^https?:\/\//i.test(t)) {
			try {
				const u = new URL(t);
				const browse = u.pathname.match(/\/browse\/([^/?#]+)/i);
				if (browse?.[1]) return browse[1];
				const last = u.pathname.split("/").filter(Boolean).pop();
				if (last && JIRA_TICKET_RE.test(last)) return last;
			} catch {
				/* ignore */
			}
		}
		return t;
	}

	function jiraHref(raw: string | undefined): string | null {
		if (!raw?.trim()) return null;
		const t = raw.trim();
		if (/^https?:\/\//i.test(t)) return t;
		return null;
	}

	async function onQuickNoteSubmit(action: QuickNoteSubmitAction): Promise<void> {
		if (logBusy) return;
		logBusy = true;
		try {
			if (action.kind === "trackTime") {
				const ok = await plugin.startQuickNoteTimer(projectPath, logDraft);
				if (ok) {
					logDraft = "";
					await loadLogActivity();
				}
				return;
			}
			const ok = await plugin.appendProjectLogEntry(
				projectPath,
				logDraft,
				action.themeId,
			);
			if (ok) {
				logDraft = "";
				await loadLogActivity();
			}
		} finally {
			logBusy = false;
		}
	}

	function onQuickNoteKeydown(ev: KeyboardEvent): void {
		if (ev.key !== "Enter" || ev.shiftKey) return;
		ev.preventDefault();
		void onQuickNoteSubmit({kind: "note"});
	}

	function openHeaderMenu(ev: MouseEvent): void {
		if (!rollup) return;
		showFulcrumProjectCardContextMenu(ev, plugin, rollup.project, hoverParentLeaf, {
			onReviewComplete: () => void loadLogActivity(),
		});
	}

	$: nextUpSeg = rollup
		? buildNextUpSegments(rollup, doneTask, 8, plugin.settings.taskTag)
		: {meetings: [], items: []};
	$: nextUpMeetings = nextUpSeg.meetings;
	$: nextUpListItems = nextUpSeg.items;

	// Meetings tab: every meeting for this project (not the capped "next up" glance above).
	$: sortedMeetings = rollup
		? [...rollup.meetings].sort((a, b) => sortMsForMeeting(b) - sortMsForMeeting(a))
		: [];
	$: upcomingMeetings = [...sortedMeetings].reverse().filter((m) => sortMsForMeeting(m) >= Date.now());
	$: pastMeetings = sortedMeetings.filter((m) => sortMsForMeeting(m) < Date.now());

	// Notes tab: every atomic note linked to this project (excluding ones that are actually
	// meetings — those live on the Meetings tab), most recent first.
	$: sortedAtomicNotes = rollup
		? (() => {
				const meetingPaths = new Set(rollup!.meetings.map((m) => m.file.path));
				return [...rollup!.atomicNotes]
					.filter((n) => !meetingPaths.has(n.file.path))
					.sort((a, b) => sortMsForAtomicNote(b) - sortMsForAtomicNote(a));
			})()
		: [];

	function timeSegmentsFor(path: string, _rev: number) {
		return plugin.timer.timeSegmentsByProject().get(path) ?? [];
	}
	$: projectTimeSegments = timeSegmentsFor(projectPath, $timerRevision);
	$: trackedTotalMinutes = rollup
		? projectTrackedMinutesWithTimeEntries(
				rollup.aggregatedTrackedMinutes,
				rollup.trackedMinutesByPath,
				projectTimeSegments,
			)
		: 0;

	$: activityRows = rollup
		? buildActivityRowModels(rollup, logEntries, {
				projectPath,
				doneTask,
				openPath,
				openTask: (t) => plugin.openIndexedTask(t, hoverParentLeaf),
				formatTracked: formatTrackedMinutesShort,
				editLogEntry: (entry) =>
					plugin.openEditLogEntryModal(projectPath, entry, () => loadLogActivity()),
				timeSegments: projectTimeSegments,
				openTimeSegment: (seg) => plugin.timer.editTimeSegment(seg),
				continueTimeSegment: (seg) => plugin.timer.continueTimeSegment(seg),
			})
		: [];

	$: activityTimestamps = rollup ? collectProjectActivityTimestamps({rollup, logEntries}, doneTask, 180) : [];

	let activityFeedPreviews: Record<string, string> = {};

	/** Stable key so async preview loads don’t apply after project/activity list changes. */
	$: activityFeedPreviewKey =
		rollup && activityRows.length > 0
			? `${projectPath}\u0000${activityRows.map((r) => r.id).join("\u0000")}\u0000${plugin.settings.atomicNoteEntryField}`
			: "";

	$: if (activityFeedPreviewKey) {
		const key = activityFeedPreviewKey;
		const rows = activityRows;
		const vault = plugin.app.vault;
		const entryField = plugin.settings.atomicNoteEntryField;
		void loadActivityFeedPreviews(vault, rows, entryField, plugin.settings.projectLogPreviewMaxLines).then((m) => {
			if (key !== activityFeedPreviewKey) return;
			activityFeedPreviews = m;
		});
	} else {
		activityFeedPreviews = {};
	}

	$: noteFolderHint =
		plugin.settings.atomicNoteFolderPrefixes.trim().length === 0;

	$: jiraTicket = rollup?.pageMeta.jira?.trim()
		? {
				label: jiraTicketLabel(rollup.pageMeta.jira),
				href: jiraHref(rollup.pageMeta.jira),
			}
		: null;
	$: remindersOpenLink = rollup
		? (void rev, void sRev, readProjectRemindersOpenLink(plugin.app, rollup.project, plugin.settings))
		: null;

	$: bannerMode = !rollup
		? "plain"
		: rollup.hasBannerImage
			? "image"
			: rollup.hasProjectColor
				? "solid"
				: "plain";

	/** White/light text on banner — only for a banner image; the solid/gradient mode is subtle enough to always use theme-adaptive text. */
	$: bannerLightFg = bannerMode === "image";

	/** Text/icon color on solid buttons that use project color as background. */
	$: ctaFgOnAccent = !rollup
		? "var(--text-on-accent)"
		: preferLightForegroundOnAccentCss(rollup.accentColorCss)
			? "rgba(255, 255, 255, 0.97)"
			: "rgba(24, 24, 28, 0.95)";

	$: statusPillText = rollup ? rollup.project.status.toUpperCase() : "";

	function statusPillKind(status: string): string {
		const x = status.toLowerCase();
		if (
			x === "active" ||
			x.includes("progress") ||
			x.includes("ongoing")
		) {
			return "active";
		}
		if (x.includes("done") || x.includes("complete") || x.includes("closed")) {
			return "done";
		}
		if (x.includes("block") || x.includes("hold") || x.includes("pause")) {
			return "blocked";
		}
		return "neutral";
	}

	$: statusKind = rollup ? statusPillKind(rollup.project.status) : "neutral";

	// Status dropdown under the pill. Fixed-position so the banner's overflow:hidden can't clip it.
	let statusMenuOpen = false;
	let statusPillEl: HTMLButtonElement | undefined;
	let statusListEl: HTMLUListElement | undefined;
	let statusMenuOptions: string[] = [];
	let statusMenuStyle = "";

	const statusLabel = (st: string): string => st.replace(/\b\w/g, (c) => c.toUpperCase());
	$: currentStatusKey = (rollup?.project.status ?? "").trim().toLowerCase();
	const isCurrentStatus = (st: string): boolean => st.trim().toLowerCase() === currentStatusKey;

	function closeStatusMenu(): void {
		statusMenuOpen = false;
	}

	function toggleStatusMenu(): void {
		if (statusMenuOpen) {
			closeStatusMenu();
			return;
		}
		statusMenuOptions = getProjectStatusOptions(plugin.app, plugin.settings);
		if (statusMenuOptions.length === 0) {
			new Notice("No statuses configured in settings.");
			return;
		}
		const r = statusPillEl?.getBoundingClientRect();
		statusMenuStyle = r
			? `top: ${Math.round(r.bottom + 4)}px; right: ${Math.max(8, Math.round(window.innerWidth - r.right))}px;`
			: "";
		statusMenuOpen = true;
	}

	function onWindowPointerDown(ev: PointerEvent): void {
		if (!statusMenuOpen) return;
		const t = ev.target as Node | null;
		if (t && (statusPillEl?.contains(t) || statusListEl?.contains(t))) return;
		closeStatusMenu();
	}

	function onWindowKeydown(ev: KeyboardEvent): void {
		if (statusMenuOpen && ev.key === "Escape") closeStatusMenu();
	}

	/** Applies at once: status in frontmatter, and the folder move when the vault files projects by status. */
	async function pickStatus(st: string): Promise<void> {
		closeStatusMenu();
		if (isCurrentStatus(st)) return;
		try {
			const newPath = await applyProjectStatusChange(plugin.app, plugin, projectPath, st, defaultApplyStatusOptions(plugin));
			if (newPath) void plugin.openProjectSummary(newPath);
		} catch (e) {
			console.error(e);
			const msg = e instanceof Error ? e.message : String(e);
			new Notice(msg.length < 120 ? msg : "Could not update project status.");
		}
	}

	// Apple Reminders of the project's linked list count as tasks in the stat cards.
	let reminderTotals = {open: 0, done: 0};
	let reminderTotalsLoadId = 0;
	async function refreshReminderTotals(path: string): Promise<void> {
		const id = ++reminderTotalsLoadId;
		const project = plugin.vaultIndex.resolveProjectByPath(path);
		try {
			const totals = project ? await loadProjectReminderTotals(plugin, project) : {open: 0, done: 0};
			if (id === reminderTotalsLoadId) reminderTotals = totals;
		} catch (e) {
			// Keep the last numbers: a failed read shouldn't make the cards drop the reminders.
			console.warn("Fulcrum: couldn't load reminder totals", e);
		}
	}
	$: void refreshReminderTotals(projectPath), void $reminderRevision;
	onMount(() => {
		const id = window.setInterval(() => void refreshReminderTotals(projectPath), 60_000);
		return () => window.clearInterval(id);
	});
	$: statOpenTasks = (rollup?.openTasks ?? 0) + reminderTotals.open;
	$: statDoneTasks = (rollup?.doneTasks ?? 0) + reminderTotals.done;
	$: statTotalTasks = (rollup?.totalTasks ?? 0) + reminderTotals.open + reminderTotals.done;

	let activeTab: ProjectSummaryTab = "overview";

	onMount(() => {
		try {
			const stored = localStorage.getItem(PROJECT_TAB_LS);
			if (stored && PROJECT_TABS.some((t) => t.id === stored)) {
				activeTab = stored as ProjectSummaryTab;
			}
		} catch {
			/* ignore */
		}
	});

	function selectTab(id: ProjectSummaryTab): void {
		activeTab = id;
		try {
			localStorage.setItem(PROJECT_TAB_LS, id);
		} catch {
			/* ignore */
		}
	}
</script>

<svelte:window
	on:pointerdown={onWindowPointerDown}
	on:keydown={onWindowKeydown}
	on:resize={closeStatusMenu}
	on:scroll|capture={closeStatusMenu}
/>

{#if rollupMissing}
	<p class="fulcrum-muted">Project not found in index. Check folder settings and frontmatter.</p>
{:else if rollupLoadError}
	<p class="fulcrum-muted">Could not load project. Try reloading the Fulcrum index.</p>
{:else if !rollup}
	<p class="fulcrum-muted">Loading project…</p>
{:else}
	<div
		class="fulcrum-project fulcrum-project--tabbed"
		style="--fulcrum-accent: {rollup.accentColorCss}; --fulcrum-cta-fg: {ctaFgOnAccent};"
	>
		<div class="fulcrum-project-header">
		<div
			class="fulcrum-project-banner fulcrum-project-banner--compact"
			class:fulcrum-project-banner--image={bannerMode === "image"}
			class:fulcrum-project-banner--solid={bannerMode === "solid"}
			class:fulcrum-project-banner--plain={bannerMode === "plain"}
			style={bannerMode === "solid"
				? `background: linear-gradient(135deg, color-mix(in srgb, ${rollup.accentColorCss} 40%, var(--background-primary)) 0%, color-mix(in srgb, ${rollup.accentColorCss} 12%, var(--background-primary)) 55%, var(--background-primary) 100%);`
				: undefined}
		>
			{#if rollup.hasBannerImage && rollup.bannerImageSrc}
				<img class="fulcrum-project-banner__img" src={rollup.bannerImageSrc} alt="" />
				<div class="fulcrum-project-banner__scrim" />
			{/if}
			<div
				class="fulcrum-project-banner__inner fulcrum-project-banner__inner--compact"
				class:fulcrum-project-banner__inner--on-dark={bannerLightFg}
				class:fulcrum-project-banner__inner--on-light={!bannerLightFg}
			>
				<div class="fulcrum-project-banner__head">
					<div class="fulcrum-project-banner__identity">
						<div class="fulcrum-project-banner__title-row">
							{#if onBackFromProject}
								<button
									type="button"
									class="fulcrum-banner-btn fulcrum-banner-btn--icon-only fulcrum-project-banner__shell-back"
									on:click={onBackFromProject}
									aria-label="Back to {backTargetLabel}"
									title="Back to {backTargetLabel}"
								>
									<span
										class="fulcrum-banner-btn__icon fulcrum-project-banner__shell-back-icon"
										use:bannerBtnIcon={"layout-dashboard"}
										aria-hidden="true"
									></span>
								</button>
							{/if}
							<h1 class="fulcrum-project-banner__title">{rollup.project.name}</h1>
						</div>
						{#if rollup.project.areaName}
							<div class="fulcrum-project-banner__area">{rollup.project.areaName}</div>
						{/if}
						{#if rollup.relatedProjects?.length > 0 || rollup.relatedProducts?.length > 0 || jiraTicket || remindersOpenLink}
							<div class="fulcrum-project-banner__related">
								{#if rollup.relatedProjects?.length > 0}
									<div class="fulcrum-project-banner__related-row">
										{#each rollup.relatedProjects as p (p.file.path)}
											<button
												type="button"
												class="fulcrum-project-related-pill"
												title={p.name}
												on:click={() => openRelatedProject(p.file.path)}
											>
												<span
													class="fulcrum-project-related-pill__icon"
													use:bannerBtnIcon={"folder"}
													aria-hidden="true"
												></span>
												<span class="fulcrum-project-related-pill__label">{p.name}</span>
											</button>
										{/each}
									</div>
								{/if}
								{#if rollup.relatedProducts?.length > 0 || jiraTicket || remindersOpenLink}
									<div class="fulcrum-project-banner__related-row">
										{#each rollup.relatedProducts as note (note.file.path)}
											<button
												type="button"
												class="fulcrum-project-related-pill"
												title={note.name}
												on:click={() => openPath(note.file.path)}
											>
												<span
													class="fulcrum-project-related-pill__icon"
													use:bannerBtnIcon={"app-window"}
													aria-hidden="true"
												></span>
												<span class="fulcrum-project-related-pill__label">{note.name}</span>
											</button>
										{/each}
										{#if jiraTicket}
											{#if jiraTicket.href}
												<a
													href={jiraTicket.href}
													target="_blank"
													rel="noopener noreferrer"
													class="fulcrum-project-related-pill"
													title={jiraTicket.label}
												>
													<span
														class="fulcrum-project-related-pill__icon"
														use:bannerBtnIcon={"square-kanban"}
														aria-hidden="true"
													></span>
													<span class="fulcrum-project-related-pill__label">{jiraTicket.label}</span>
												</a>
											{:else}
												<span class="fulcrum-project-related-pill" title={jiraTicket.label}>
													<span
														class="fulcrum-project-related-pill__icon"
														use:bannerBtnIcon={"square-kanban"}
														aria-hidden="true"
													></span>
													<span class="fulcrum-project-related-pill__label">{jiraTicket.label}</span>
												</span>
											{/if}
										{/if}
										{#if remindersOpenLink}
											<ProjectLinkPill
												href={remindersOpenLink.href}
												label={remindersOpenLink.label}
												title={remindersOpenLink.title}
												icon="bell"
											/>
										{/if}
									</div>
								{/if}
							</div>
						{/if}
						{#if rollup.pageMeta.description}
							<p class="fulcrum-project-banner__desc">{rollup.pageMeta.description}</p>
						{/if}
						{#if rollup.pageMeta.agentSummary?.trim()}
							<div class="fulcrum-project-banner__agent-summary">
								<span
									class="fulcrum-project-banner__agent-summary-icon"
									use:bannerBtnIcon={"bot"}
									aria-hidden="true"
								></span>
								<p class="fulcrum-project-banner__agent-summary-text">
									{rollup.pageMeta.agentSummary}
								</p>
							</div>
						{/if}
					</div>
					<div class="fulcrum-project-banner__head-actions-col">
						<div class="fulcrum-project-banner__head-actions">
							<ProjectHeaderActiveTimers {plugin} {projectPath} />
							{#if canNewNoteFromTemplate}
								<button
									type="button"
									class="fulcrum-banner-btn fulcrum-banner-btn--icon-only"
									aria-label="New note from template"
									title="New note from template"
									on:click={() => void plugin.createNewNoteFromTemplateForProject(projectPath, hoverParentLeaf)}
								>
									<span class="fulcrum-banner-btn__icon" use:bannerBtnIcon={"file-plus"} aria-hidden="true"></span>
								</button>
							{/if}
							{#if canNewInlineTask}
								<button
									type="button"
									class="fulcrum-banner-btn fulcrum-banner-btn--icon-only"
									aria-label="New task"
									title="New task"
									on:click={() => plugin.openNewInlineTaskForProject(projectPath)}
								>
									<span class="fulcrum-banner-btn__icon" use:bannerBtnIcon={"square-check"} aria-hidden="true"></span>
								</button>
							{/if}
							{#if canNewTaskNote}
								<button
									type="button"
									class="fulcrum-banner-btn fulcrum-banner-btn--icon-only"
									aria-label="New task note"
									title="New task note"
									on:click={() => plugin.openTaskNoteCreateForProject(projectPath)}
								>
									<span class="fulcrum-banner-btn__icon" use:bannerBtnIcon={"file-plus-2"} aria-hidden="true"></span>
								</button>
							{/if}
							<button
								type="button"
								class="fulcrum-banner-btn fulcrum-banner-btn--icon-only"
								aria-label="Quick note"
								title="Quick note"
								on:click={() => plugin.openQuickProjectNoteModal(projectPath)}
							>
								<span class="fulcrum-banner-btn__icon" use:bannerBtnIcon={"notebook-pen"} aria-hidden="true"></span>
							</button>
							{#if statusPillText}
								<button
									type="button"
									bind:this={statusPillEl}
									class="fulcrum-status-pill fulcrum-status-pill--banner fulcrum-status-pill--jira fulcrum-status-pill--clickable"
									data-fulcrum-status={statusKind}
									title="Change status"
									aria-haspopup="listbox"
									aria-expanded={statusMenuOpen}
									on:click={toggleStatusMenu}
								>
									{statusPillText}
								</button>
								{#if statusMenuOpen}
									<ul
										bind:this={statusListEl}
										class="fulcrum-status-dropdown"
										role="listbox"
										aria-label="Project status"
										style={statusMenuStyle}
									>
										{#each statusMenuOptions as st (st)}
											<li role="presentation">
												<button
													type="button"
													role="option"
													class="fulcrum-status-dropdown__item"
													class:fulcrum-status-dropdown__item--current={isCurrentStatus(st)}
													aria-selected={isCurrentStatus(st)}
													on:click={() => void pickStatus(st)}
												>
													<span class="fulcrum-status-dropdown__check" aria-hidden="true">{isCurrentStatus(st) ? "✓" : ""}</span>
													{statusLabel(st)}
												</button>
											</li>
										{/each}
									</ul>
								{/if}
							{/if}
							<button
								type="button"
								class="fulcrum-banner-btn fulcrum-banner-btn--icon-only fulcrum-project-banner__menu-btn"
								aria-label="Project actions"
								title="Project actions"
								on:click={openHeaderMenu}
							>
								<span class="fulcrum-banner-btn__icon" use:bannerBtnIcon={"circle-ellipsis"} aria-hidden="true"></span>
							</button>
						</div>
					</div>
				</div>
				<div class="fulcrum-project-banner__activity-graph-row">
						<div
							class="fulcrum-project-banner__activity-graph"
							use:activityBarGraph={{
								timestamps: activityTimestamps,
								accentColor: rollup.accentColorCss,
							}}
							role="img"
							aria-label="Project activity in the last 180 days"
						></div>
						<span class="fulcrum-project-banner__activity-graph-label">Activity · last 180 days</span>
					</div>
				</div>
			</div>

		<div class="fulcrum-hero-row fulcrum-hero-row--quad fulcrum-project-hero-row">
				<div class="fulcrum-mega-stat fulcrum-mega-stat--neutral">
					<div class="fulcrum-mega-stat__value">
						{formatTrackedMinutesShort(trackedTotalMinutes) || "0m"}
					</div>
					<div class="fulcrum-mega-stat__label">Time tracked</div>
				</div>
				<div class="fulcrum-mega-stat fulcrum-mega-stat--neutral">
					<div class="fulcrum-mega-stat__value">
						{statDoneTasks}<span class="fulcrum-mega-stat__sub"> / {statTotalTasks}</span>
					</div>
					<div class="fulcrum-mega-stat__label">Completed</div>
				</div>
				<div class="fulcrum-mega-stat fulcrum-mega-stat--neutral">
					<div class="fulcrum-mega-stat__value">{statOpenTasks}</div>
					<div class="fulcrum-mega-stat__label">Open tasks</div>
				</div>
				<div class="fulcrum-mega-stat fulcrum-mega-stat--neutral">
					<div class="fulcrum-mega-stat__value">{rollup.atomicNotes.length}</div>
					<div class="fulcrum-mega-stat__label">Notes</div>
				</div>
			</div>

		<nav class="fulcrum-project-tabs" aria-label="Project views">
			{#each PROJECT_TABS as tab (tab.id)}
				<button
					type="button"
					class="fulcrum-project-tabs__btn"
					class:fulcrum-project-tabs__btn--active={activeTab === tab.id}
					aria-selected={activeTab === tab.id}
					role="tab"
					style={activeTab === tab.id ? `--fulcrum-tab-accent: ${rollup.accentColorCss};` : undefined}
					on:click={() => selectTab(tab.id)}
				>
					{tab.label}
				</button>
			{/each}
		</nav>
		</div>

		<div
			class="fulcrum-project-tab-panel"
			class:fulcrum-project-tab-panel--fill={activeTab === "board" ||
				activeTab === "calendar" ||
				activeTab === "timeline"}
			class:fulcrum-project-tab-panel--scroll={activeTab === "overview" ||
				activeTab === "meetings" ||
				activeTab === "tasks" ||
				activeTab === "notes" ||
				activeTab === "files"}
		>
		{#if activeTab === "overview"}
		<div class="fulcrum-project-meta-strip">
			<div class="fulcrum-project-meta-strip__row">
				{#if rollup.pageMeta.lastReviewed}
					<span>
						Last reviewed {formatShortMonthDay(rollup.pageMeta.lastReviewed)}
						{#if daysSinceReview !== null}
							<span class="fulcrum-meta-days fulcrum-meta-days--since">
								(+{daysSinceReview}d)
							</span>
						{/if}
					</span>
				{/if}
				{#if rollup.pageMeta.lastReviewed && rollup.pageMeta.nextReview}
					<span class="fulcrum-meta-sep">·</span>
				{/if}
				{#if rollup.pageMeta.nextReview}
					<span>
						Next review {formatShortMonthDay(rollup.pageMeta.nextReview)}
						{#if daysReview !== null}
							<span class="fulcrum-meta-days" style="color: {colorReview};">
								({daysReview}d)
							</span>
						{/if}
					</span>
				{/if}
			</div>
		</div>

		<ProjectActiveTimers {plugin} {projectPath} />

		<section class="fulcrum-section fulcrum-section--quick-notes" aria-label="Quick notes">
			<div class="fulcrum-quick-notes-row">
				<textarea
					class="fulcrum-quick-note-input"
					rows="1"
					placeholder="Add a quick note…"
					bind:value={logDraft}
					use:wikilinkSuggest={{app: plugin.app, sourcePath: projectPath}}
					disabled={logBusy}
					on:keydown={onQuickNoteKeydown}
				/>
				<QuickNoteSubmitButton
					disabled={logBusy}
					themes={quickNoteThemes}
					onSubmit={(action) => void onQuickNoteSubmit(action)}
				/>
			</div>
		</section>

		<section class="fulcrum-section">
			<div class="fulcrum-section-head">
				<h2 class="fulcrum-section-head__title">Next up</h2>
			</div>
			{#if nextUpMeetings.length === 0 && nextUpListItems.length === 0}
				<p class="fulcrum-muted">Nothing on the horizon...</p>
			{:else}
				{#if nextUpMeetings.length > 0}
					<div class="fulcrum-next-up-meetings-row" role="list" aria-label="Upcoming meetings">
						{#each nextUpMeetings as m (m.file.path)}
							<div class="fulcrum-next-up-meetings-row__cell" role="listitem">
								<NextUpMeetingCard meeting={m} onOpen={openPath} />
							</div>
						{/each}
					</div>
				{/if}
				{#if nextUpListItems.length > 0}
					<ul
						class="fulcrum-activity-list fulcrum-activity-list--timeline fulcrum-next-up-list"
						class:fulcrum-next-up-list--with-meetings-above={nextUpMeetings.length > 0}
					>
						{#each nextUpListItems as item}
							<li>
								{#if item.kind === "task" && item.task}
									<TaskCard
										{plugin}
										task={item.task}
										done={isDoneStatus(item.task.status, doneTask)}
										anchorLeaf={hoverParentLeaf}
										showInlineTimer={true}
									/>
								{:else if item.kind === "note" && item.note}
									<ActivityRow
										variant="icon"
										title={item.note.entryTitle}
										chips={noteChipsNext(item.note)}
										kind="note"
										timelineEmoji={leadingTimelineEmojiFromNoteType(item.note.noteType)}
										whenClick={() => item.note && openPath(item.note.file.path)}
										accentColorCss={rollup.accentColorCss}
										{plugin}
										hoverParentLeaf={hoverParentLeaf}
										hoverPath={item.note.file.path}
									/>
								{/if}
							</li>
						{/each}
					</ul>
				{/if}
			{/if}
		</section>

		<ProjectPageSections {plugin} {projectPath} />

		<section class="fulcrum-section">
			<h2>Activity</h2>
			{#if noteFolderHint && rollup.atomicNotes.length === 0 && activityRows.length === 0}
				<p class="fulcrum-muted">
					Add atomic note folder prefixes in Fulcrum settings to include linked notes here.
				</p>
			{:else}
				<DashboardActivityFeed
					rows={activityRows}
					{plugin}
					{hoverParentLeaf}
					previews={activityFeedPreviews}
					accentColorCss={rollup.accentColorCss}
					emptyMessage="No activity to show yet."
				/>
			{/if}
		</section>

		{#if rollup.relatedPeople?.length > 0}
			<section class="fulcrum-section fulcrum-section--people">
				<h2 class="fulcrum-section--people__title">Related people</h2>
				<div class="fulcrum-people-grid">
					{#each rollup.relatedPeople as person (person.file?.path ?? `ghost:${person.linkText}`)}
						<PersonCard person={person} {plugin} onKnownClick={openPersonPath} />
					{/each}
				</div>
			</section>
		{/if}

		{:else if activeTab === "meetings"}
			{#if upcomingMeetings.length === 0 && pastMeetings.length === 0}
				<p class="fulcrum-muted">No meetings linked to this project yet.</p>
			{:else}
				{#if upcomingMeetings.length > 0}
					<section class="fulcrum-section">
						<h2>Upcoming</h2>
						<div class="fulcrum-next-up-meetings-row" role="list" aria-label="Upcoming meetings">
							{#each upcomingMeetings as m (m.file.path)}
								<div class="fulcrum-next-up-meetings-row__cell" role="listitem">
									<NextUpMeetingCard meeting={m} onOpen={openPath} />
								</div>
							{/each}
						</div>
					</section>
				{/if}
				{#if pastMeetings.length > 0}
					<section class="fulcrum-section">
						<h2>Past</h2>
						<div class="fulcrum-next-up-meetings-row" role="list" aria-label="Past meetings">
							{#each pastMeetings as m (m.file.path)}
								<div class="fulcrum-next-up-meetings-row__cell" role="listitem">
									<NextUpMeetingCard meeting={m} onOpen={openPath} />
								</div>
							{/each}
						</div>
					</section>
				{/if}
			{/if}
		{:else if activeTab === "tasks"}
			<TaskListPanel
				{plugin}
				{hoverParentLeaf}
				filterProjectPath={projectPath}
				embedded={true}
				scheduleDragContext={false}
			/>
		{:else if activeTab === "notes"}
			{#if sortedAtomicNotes.length === 0}
				<p class="fulcrum-muted">No notes linked to this project yet.</p>
			{:else}
				<div class="fulcrum-next-up-meetings-row" role="list" aria-label="Notes">
					{#each sortedAtomicNotes as n (n.file.path)}
						<div class="fulcrum-next-up-meetings-row__cell" role="listitem">
							<NoteCard note={n} onOpen={openPath} />
						</div>
					{/each}
				</div>
			{/if}
		{:else if activeTab === "board"}
			<KanbanMain {plugin} {hoverParentLeaf} filterProjectPath={projectPath} embedded={true} />
		{:else if activeTab === "timeline"}
			<GanttMain
				{plugin}
				{hoverParentLeaf}
				filterProjectPath={projectPath}
				variant="compact"
				embedded={true}
			/>
		{:else if activeTab === "calendar"}
			<CalendarMain
				{plugin}
				{hoverParentLeaf}
				filterProjectPath={projectPath}
				projectAtomicNotes={rollup.atomicNotes}
				embedded={true}
			/>
		{:else if activeTab === "files"}
			<ProjectFilesTab {plugin} {projectPath} {hoverParentLeaf} />
		{/if}
		</div>
	</div>
{/if}
