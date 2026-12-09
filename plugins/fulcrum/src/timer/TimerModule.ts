import {daybookConnection} from "../daybook/connection";
import {
	App,
	MarkdownView,
	normalizePath,
	type MarkdownPostProcessorContext,
	MarkdownRenderChild,
	Modal,
	Notice,
	Setting,
	ItemView,
	Workspace,
	WorkspaceLeaf,
	TFile,
	TFolder,
	setIcon,
	type ObsidianProtocolData,
} from "obsidian";
import type {FulcrumTimerHost} from "./host";
import {requestUrl} from "obsidian";
import {DaybookTimeStore, newTimerEntryId, type PendingOp, type StoreStatus} from "./daybookTimeStore";
import {DaybookTimerBackend} from "./daybookTimerBackend";
import {isReminderTimerKey} from "./daybookTimeStore";
import {TimerControl} from "./timerControl";
import {StartTimerModal} from "./StartTimerModal";
import {TimerEntryModal} from "./TimerEntryModal";
import {continuedLabel} from "./continueLabel";
import type {TimeSegmentActivity} from "../fulcrum/utils/projectActivity";
import {syncReminderTimerButtons} from "../daybook/reminderCard";
import {timerRevision} from "../fulcrum/stores";
import type {TimerSettings, QuickStartGroupBy} from "./settings";
import type {IndexedProject} from "../fulcrum/types";
import {isUnderFolder} from "../fulcrum/utils/paths";
import {
	applyCompletedMemoryOverrides,
	entryTimestampNow,
	isRunningTimerEntry,
	normalizeTimerEntries,
	parseTimerTimestampMs,
	readTimerEntriesFromFm,
	setTimerEntryProvider,
	resolveEntriesWriteKey,
	sameEntryTimestamp,
	shiftRunningTimerStart,
} from "../fulcrum/utils/timerEntries";
import {allPlannedReadKeys, allEntriesReadKeys} from "./settings";
import type {
	TimeEntry,
	PlannedBlock,
	TimerQuery,
	PageTimeData,
	CachedFileData,
	EntryCache,
	TemplateData,
	TemplateGroupResult,
	QuickStartDurationMaps,
	NoteEntryGroup,
	QuickStartItemPublic,
	PlannedBlockPublic,
	PlannedBlockUpsertInput,
} from "./types";
import {FULCRUM_PLANNED_DRAG_MIME} from "./types";
import {ActiveTimersPanel} from "./ActiveTimersPanel";
import {
	formatLongRunningNotice,
	longRunningReminderKey,
	shouldNotifyLongRunning,
} from "./longRunningReminder";
import {applyTaskStatusChange} from "../fulcrum/kanban/taskFieldUpdate";
import {taskIsDone} from "../fulcrum/taskCardInteractions";
import {normalizeStatusKey} from "../fulcrum/settingsDefaults";
import {resolveInProgressStatus} from "../fulcrum/utils/taskStatusDisplay";
import {openMarkdownInMainWorkspaceTab} from "../fulcrum/openBesideFulcrum";
import {
	applyFulcrumProjectAccent,
	preferLightForegroundOnAccentCss,
	resolveProjectAccentCss,
} from "../fulcrum/utils/projectVisual";
import {get} from "svelte/store";
import {areaFilterState} from "../fulcrum/stores";
import {
	buildAreaLifeModeMap,
	isAreaFilterWideOpen,
	quickStartPassesAreaFilter,
} from "../fulcrum/utils/areaFocusFilter";

/** Markdown fence for the inline timer UI (legacy alias: `lapse`). */
export const FULCRUM_TIMER_CODE_BLOCK_LANG = "fulcrum-timer";

const FULCRUM_TIMER_FENCE_SNIPPET = `\n\n\`\`\`${FULCRUM_TIMER_CODE_BLOCK_LANG}\n\`\`\`\n`;

const FULCRUM_TIMER_FENCE_RE = /```[\t ]*(?:lapse|fulcrum-timer)\b/im;

export class TimerModule {
	host: FulcrumTimerHost;

	constructor(host: FulcrumTimerHost) {
		this.host = host;
	}

	get app() {
		return this.host.app;
	}

	get settings(): TimerSettings {
		return this.host.settings.timer;
	}

	register(cb: () => void): void {
		this.host.register(cb);
	}

	registerEvent(eventRef: import("obsidian").EventRef): void {
		this.host.registerEvent(eventRef);
	}

	addCommand(command: Parameters<FulcrumTimerHost["addCommand"]>[0]): void {
		this.host.addCommand(command);
	}

	registerMarkdownCodeBlockProcessor(
		language: string,
		handler: Parameters<FulcrumTimerHost["registerMarkdownCodeBlockProcessor"]>[1],
	): void {
		this.host.registerMarkdownCodeBlockProcessor(language, handler);
	}

	registerMarkdownPostProcessor(
		handler: Parameters<FulcrumTimerHost["registerMarkdownPostProcessor"]>[0],
	): void {
		this.host.registerMarkdownPostProcessor(handler);
	}

	registerView(
		type: string,
		viewCreator: Parameters<FulcrumTimerHost["registerView"]>[1],
	): void {
		this.host.registerView(type, viewCreator);
	}

	registerObsidianProtocolHandler(
		protocol: string,
		handler: Parameters<FulcrumTimerHost["registerObsidianProtocolHandler"]>[1],
	): void {
		this.host.registerObsidianProtocolHandler(protocol, handler);
	}

	addStatusBarItem(): HTMLElement {
		return this.host.addStatusBarItem();
	}

	async loadData(): Promise<Record<string, unknown>> {
		return (await this.host.loadData()) ?? {};
	}

	async saveData(data: Record<string, unknown>): Promise<void> {
		await this.host.saveData(data);
	}
	timeData: Map<string, PageTimeData> = new Map();
	/** Set when `timerBackend` is "daybook": time entries live on the Daybook server, not in the notes. */
	daybook: DaybookTimerBackend | null = null;
	/** Start / stop / adjust for the timer panel and card buttons (Daybook mode only). */
	control: TimerControl | null = null;
	/** Project note of each reminder a timer was started on here (reminders have no note to read it from). */
	private readonly reminderProjects = new Map<string, string>();
	/** Latest sync state of the Daybook store, shown in the status bar. */
	daybookStatus: StoreStatus = {state: "idle"};
	entryCache: EntryCache = {}; // In-memory cache indexed by file path (lazy-loaded)
	cacheSaveTimeout: number | null = null; // Debounce cache saves
	statusBarItem: HTMLElement | null = null; // Status bar element
	statusBarUpdateInterval: number | null = null; // Interval for updating status bar
	private longRunningReminderInterval: number | null = null;
	private longRunningLastNotified = new Map<string, number>();
	pendingSaves: Promise<void>[] = []; // Track pending save operations
	/** Suppress metadata-cache reload while timer frontmatter (or related note YAML) is being written. */
	private frontmatterReloadSuppressCounts = new Map<string, number>();
	private timerEntryReloadHandles = new Map<string, number>();
	/** Per-note refresh callbacks for inline ```fulcrum-timer widgets. */
	private timerWidgetRefreshCallbacks = new Map<string, Set<() => void>>();
	/**
	 * Paths whose frontmatter currently has timer keys — lets `getActiveTimers()` skip
	 * a full vault scan on every call. Built once, then kept current incrementally by
	 * the metadataCache 'changed' / vault 'delete' / 'rename' handlers below.
	 */
	private timerFrontmatterCandidates = new Set<string>();
	private timerCandidateIndexReady = false;
	private timerCandidateIndexBuilding: Promise<void> | null = null;
	colorMeasurementEl: HTMLElement | null = null; // Hidden element for measuring computed colors
	/** Planner note path → cached planned blocks (mtime-validated). */
	plannedDayCache: Map<string, { mtime: number; blocks: PlannedBlock[] }> = new Map();
	activityEmbed: TimerActivityView | null = null;
	sessionsEmbed: TimerSessionsView | null = null;
	quickStartPanel: TimerQuickStartView | null = null;
	entryGridEmbed: TimerEntryGridView | null = null;
	activeTimersPanel: ActiveTimersPanel | null = null;
	/** Separate instances for the floating pop-out HUD (do not share docked leaf containers). */
	floatingActiveTimersPanel: ActiveTimersPanel | null = null;
	dashboardActiveTimersPanel: ActiveTimersPanel | null = null;
	projectActiveTimersPanel: ActiveTimersPanel | null = null;
	projectActiveTimersPath: string | null = null;
	todayActiveTimersPanel: ActiveTimersPanel | null = null;
	floatingQuickStartPanel: TimerQuickStartView | null = null;

	/** Per-device (not synced) key for writes the server hasn't acknowledged yet. */
	private static readonly DAYBOOK_QUEUE_KEY = "fulcrum-daybook-pending-writes";

	/** Start the Daybook store and the polling that keeps this device current. No-op in vault mode. */
	private initDaybookBackend(): void {
		if (this.settings.timerBackend !== "daybook") return;
		const getConfig = () => daybookConnection(this.app, this.host.settings);
		if (!getConfig()) {
			new Notice(
				"Fulcrum: time entries are set to Daybook, but the server URL or token isn't set. Open Settings → Fulcrum → Daybook.",
				12000,
			);
		}
		const store = new DaybookTimeStore({
			request: async (o) => {
				const res = await requestUrl({
					url: o.url,
					method: o.method,
					headers: o.headers,
					body: o.body,
					contentType: o.headers["Content-Type"],
					throw: false,
				});
				let json: unknown = null;
				try {
					json = res.json;
				} catch {
					/* empty or non-JSON body (204) */
				}
				return {status: res.status, json};
			},
			getConfig,
			loadQueue: () => {
				const raw = this.app.loadLocalStorage(TimerModule.DAYBOOK_QUEUE_KEY);
				return Array.isArray(raw) ? (raw as PendingOp[]) : [];
			},
			saveQueue: (ops) => this.app.saveLocalStorage(TimerModule.DAYBOOK_QUEUE_KEY, ops.length ? ops : null),
		});
		let warnedAuth = false;
		store.onStatus((status) => {
			this.daybookStatus = status;
			this.updateStatusBar();
			if (status.state === "auth" && !warnedAuth) {
				warnedAuth = true;
				new Notice("Fulcrum: Daybook rejected the API token. Check the secret in Settings → Fulcrum → Time → Daybook.", 12000);
			}
		});
		this.daybook = new DaybookTimerBackend(
			store,
			(paths, source) => this.onDaybookEntriesChanged(paths, source),
			Date.now,
			(path) => (isReminderTimerKey(path) ? this.reminderProjects.get(path) ?? null : this.projectPathForNote(path)),
		);
		this.control = new TimerControl(this.daybook, (key, project) => {
			if (project) this.reminderProjects.set(key, project);
		});
		// Play/stop buttons on reminder cards follow the running timer wherever it changes.
		this.register(timerRevision.subscribe(() => syncReminderTimerButtons(this.control)));
		this.addDaybookTimerCommands();
		setTimerEntryProvider((path) => this.daybook?.entriesFor(path) ?? []);
		this.register(() => {
			setTimerEntryProvider(null);
			store.dispose();
		});
		void this.daybook.ensureLoaded();
		// Timers started or stopped on the phone or another machine show up within seconds; a full reload
		// every few minutes and whenever the window regains focus catches edits to older entries.
		const running = window.setInterval(() => void this.daybook?.refreshRunning(), 15_000);
		const full = window.setInterval(() => void this.daybook?.refreshAll(), 5 * 60_000);
		this.register(() => {
			window.clearInterval(running);
			window.clearInterval(full);
		});
		this.host.registerDomEvent(window, "focus", () => void this.daybook?.refreshAll());
		if (store.pending) void store.flush();
	}

	/** The Daybook mirror changed: adopt remote changes into `timeData`, then refresh what's on screen. */
	private onDaybookEntriesChanged(paths: string[], source: "remote" | "local"): void {
		if (source === "remote") {
			for (const path of paths) {
				// Time on a reminder has no note: it lives only in the Daybook mirror (timer panel, cards).
				if (isReminderTimerKey(path)) continue;
				const entries = (this.daybook?.entriesFor(path) ?? []).map((e) => ({...e, tags: [...e.tags]}));
				if (entries.length === 0) {
					this.timeData.delete(path);
				} else {
					const totalTimeTracked = entries.filter((e) => e.endTime !== null).reduce((sum, e) => sum + e.duration, 0);
					this.timeData.set(path, {entries, totalTimeTracked});
				}
			}
		}
		this.updateStatusBar();
		for (const path of paths) this.refreshTimerWidgetsForFile(path);
		this.host.bumpTimerRevision?.();
	}

	async loadTimerCache(): Promise<void> {
		const data = await this.loadData();
		const raw = data.timerEntryCache ?? data.entryCache;
		if (raw && typeof raw === "object") {
			this.entryCache = raw as EntryCache;
		}
	}

	async mountActivityPanel(container: HTMLElement): Promise<void> {
		if (!this.activityEmbed) {
			this.activityEmbed = new TimerActivityView(this);
		} else {
			this.activityEmbed.unmount();
		}
		this.activityEmbed.embedContainer = container;
		await this.activityEmbed.render();
	}

	async mountSessionsPanel(container: HTMLElement): Promise<void> {
		if (!this.sessionsEmbed) {
			this.sessionsEmbed = new TimerSessionsView(this);
		}
		this.sessionsEmbed.embedContainer = container;
		await this.sessionsEmbed.render();
	}

	async mountQuickStartView(container: HTMLElement): Promise<void> {
		if (!this.quickStartPanel) {
			this.quickStartPanel = new TimerQuickStartView(this);
		}
		this.quickStartPanel.embedContainer = container;
		await this.quickStartPanel.render();
	}

	unmountQuickStartView(): void {
		this.quickStartPanel?.unmount();
		if (this.quickStartPanel?.embedContainer) {
			this.quickStartPanel.embedContainer.empty();
			this.quickStartPanel.embedContainer = null;
		}
	}

	async mountEntryGridPanel(container: HTMLElement): Promise<void> {
		if (!this.entryGridEmbed) {
			this.entryGridEmbed = new TimerEntryGridView(this);
		}
		this.entryGridEmbed.embedContainer = container;
		await this.entryGridEmbed.render();
	}

	async mountActiveTimersView(container: HTMLElement): Promise<void> {
		if (!this.activeTimersPanel) {
			this.activeTimersPanel = new ActiveTimersPanel(this);
		}
		await this.activeTimersPanel.render(container);
	}

	unmountActiveTimersView(): void {
		this.activeTimersPanel?.unmount();
		this.activeTimersPanel = null;
	}

	async mountDashboardActiveTimers(container: HTMLElement): Promise<void> {
		if (!this.dashboardActiveTimersPanel) {
			this.dashboardActiveTimersPanel = new ActiveTimersPanel(this);
		}
		await this.dashboardActiveTimersPanel.render(container, {
			showHeader: false,
			listLayout: "grid",
		});
	}

	async refreshDashboardActiveTimers(): Promise<void> {
		await this.dashboardActiveTimersPanel?.refresh();
	}

	unmountDashboardActiveTimers(): void {
		this.dashboardActiveTimersPanel?.unmount();
		if (this.dashboardActiveTimersPanel) {
			this.dashboardActiveTimersPanel = null;
		}
	}

	async mountProjectActiveTimers(
		container: HTMLElement,
		projectPath: string,
	): Promise<void> {
		if (!this.projectActiveTimersPanel) {
			this.projectActiveTimersPanel = new ActiveTimersPanel(this);
		}
		this.projectActiveTimersPath = projectPath;
		await this.projectActiveTimersPanel.render(container, {
			showHeader: false,
			listLayout: "grid",
			filterProjectPath: projectPath,
		});
	}

	async refreshProjectActiveTimers(): Promise<void> {
		await this.projectActiveTimersPanel?.refresh();
	}

	unmountProjectActiveTimers(): void {
		this.projectActiveTimersPanel?.unmount();
		if (this.projectActiveTimersPanel) {
			this.projectActiveTimersPanel = null;
		}
		this.projectActiveTimersPath = null;
	}

	async mountTodayActiveTimers(container: HTMLElement): Promise<void> {
		if (!this.todayActiveTimersPanel) {
			this.todayActiveTimersPanel = new ActiveTimersPanel(this);
		}
		await this.todayActiveTimersPanel.render(container, {
			showHeader: false,
			listLayout: "stack",
		});
	}

	async refreshTodayActiveTimers(): Promise<void> {
		await this.todayActiveTimersPanel?.refresh();
	}

	unmountTodayActiveTimers(): void {
		this.todayActiveTimersPanel?.unmount();
		if (this.todayActiveTimersPanel) {
			this.todayActiveTimersPanel = null;
		}
	}

	async mountFloatingTimersHud(root: HTMLElement): Promise<void> {
		root.empty();
		root.addClass("fulcrum-floating-timers");

		const activeHost = root.createDiv({cls: "fulcrum-floating-timers__active-host"});
		if (!this.floatingActiveTimersPanel) {
			this.floatingActiveTimersPanel = new ActiveTimersPanel(this);
		}
		await this.floatingActiveTimersPanel.render(activeHost);

		const quickHost = root.createDiv({cls: "fulcrum-floating-timers__quick-host"});
		if (!this.floatingQuickStartPanel) {
			this.floatingQuickStartPanel = new TimerQuickStartView(this);
		}
		this.floatingQuickStartPanel.compactChrome = true;
		this.floatingQuickStartPanel.embedContainer = quickHost;
		await this.floatingQuickStartPanel.render();
	}

	unmountFloatingTimersHud(): void {
		this.floatingActiveTimersPanel?.unmount();
		this.floatingQuickStartPanel?.unmount();
		if (this.floatingQuickStartPanel?.embedContainer) {
			this.floatingQuickStartPanel.embedContainer.empty();
			this.floatingQuickStartPanel.embedContainer = null;
		}
	}

	refreshActivityPanel(): void {
		void this.activityEmbed?.refresh();
		void this.activeTimersPanel?.refresh();
		void this.floatingActiveTimersPanel?.refresh();
		void this.dashboardActiveTimersPanel?.refresh();
		void this.projectActiveTimersPanel?.refresh();
		void this.todayActiveTimersPanel?.refresh();
		this.host.bumpTimerRevision?.();
		// Native widget bridge (tabled): this.host.scheduleWidgetBridgeSync?.();
	}

	refreshActivityEmbed(): void {
		void this.activityEmbed?.refresh();
	}

	refreshSessionsPanel(): void {
		void this.sessionsEmbed?.render();
	}

	refreshQuickStartPanel(): void {
		this.quickStartPanel?.invalidateQuickStartDataCache();
		this.floatingQuickStartPanel?.invalidateQuickStartDataCache();
	}

	refreshEntryGridPanel(): void {
		void this.entryGridEmbed?.render();
	}

	refreshAllEmbeddedPanels(): void {
		this.refreshActivityPanel();
		this.refreshSessionsPanel();
		this.refreshQuickStartPanel();
		this.refreshEntryGridPanel();
	}

	async getQuickStartItemsPublic(): Promise<QuickStartItemPublic[]> {
		const list = this.filterTemplateDataByAreaFocus(await this.getTemplateDataList());
		return list.map((d) => this.templateDataToPublic(d));
	}

	async startTimerForProject(projectName: string, projectFilePath: string): Promise<void> {
		const picked = await this.pickQuickStartForProject(projectName, projectFilePath);
		if (!picked) {
			new Notice("No Quick Start items available. Add templates in Fulcrum timer settings.");
			return;
		}
		await this.executeQuickStartPublic(picked);
	}

	async pickQuickStartForProject(
		projectName: string,
		projectFilePath: string,
	): Promise<QuickStartItemPublic | null> {
		const items = await this.getQuickStartItemsPublic();
		if (!items.length) return null;
		const tokens = new Set<string>();
		const n = projectName.trim();
		if (n) tokens.add(n);
		const base = projectFilePath.split("/").pop()?.replace(/\.md$/i, "") ?? "";
		if (base) tokens.add(base);
		const f = this.app.vault.getAbstractFileByPath(projectFilePath);
		if (f instanceof TFile) {
			const lt = this.app.metadataCache.fileToLinktext(f, projectFilePath, false);
			if (lt) tokens.add(lt.replace(/\.md$/i, "").trim());
		}
		const matching = items.filter((item) => {
			if (item.projectSourcePath && item.projectSourcePath === projectFilePath) return true;
			const p = (item.project ?? "").replace(/\[\[|\]\]/g, "").trim();
			const g = (item.groupValue ?? "").replace(/\[\[|\]\]/g, "").trim();
			for (const t of tokens) {
				if (p && p === t) return true;
				if (g && g === t) return true;
			}
			return false;
		});
		const template = matching.find((i) => i.kind === "template");
		if (template) return template;
		const hub = matching.find((i) => i.kind === "project");
		if (hub) return hub;
		return items.find((i) => i.kind === "template") ?? items[0] ?? null;
	}

	async startTimerInNote(
		notePath: string,
		options?: { projectName?: string | null; noteTitle?: string | null },
	): Promise<void> {
		await this.runStartTimerInNoteFromApi(notePath, options);
	}

	filterTemplateDataByAreaFocus(list: TemplateData[]): TemplateData[] {
		const state = get(areaFilterState);
		if (isAreaFilterWideOpen(state)) return list;
		const snapshot = this.host.vaultIndex.getSnapshot();
		const settings = this.host.settings;
		const lifeModeMap = buildAreaLifeModeMap(snapshot.areas, {
			projects: snapshot.projects,
			app: this.app,
			typeField: settings.typeField,
			areaTypeValue: settings.areaTypeValue,
			settings,
		});
		return list.filter((d) =>
			quickStartPassesAreaFilter(d, snapshot, state, lifeModeMap),
		);
	}

	async onload() {
		const pluginStartTime = Date.now();
		await this.loadTimerCache();
		this.initDaybookBackend();
		const warmIndex = window.setTimeout(() => {
			void this.ensureTimerCandidateIndex();
		}, 3000);
		this.register(() => window.clearTimeout(warmIndex));

		console.log(`Fulcrum timer: Plugin loading... (${Date.now() - pluginStartTime}ms)`);

		this.register(
			areaFilterState.subscribe(() => {
				this.refreshQuickStartPanel();
			}),
		);

		// Listen to metadata cache changes to automatically invalidate stale cache entries
		this.registerEvent(
			this.app.metadataCache.on('changed', (file) => {
				if (!(file instanceof TFile)) return;
				if (this.isFrontmatterReloadSuppressed(file.path)) return;
				this.invalidateCacheForFile(file.path);
				const fm = this.app.metadataCache.getFileCache(file)?.frontmatter as
					| Record<string, unknown>
					| undefined;
				const hasTimerFm = this.fileHasTimerFrontmatter(fm);
				if (hasTimerFm) {
					this.timerFrontmatterCandidates.add(file.path);
				} else {
					this.timerFrontmatterCandidates.delete(file.path);
				}
				if (!hasTimerFm && !this.timeData.has(file.path)) {
					return;
				}
				// Active editor notes update metadata on every keystroke — reload on save instead.
				if (this.app.workspace.getActiveFile()?.path === file.path && this.isFileOpenInMarkdownEditor(file.path)) {
					return;
				}
				this.scheduleTimerEntryReload(file.path);
			}),
		);

		this.registerEvent(
			this.app.vault.on('modify', (file) => {
				if (!(file instanceof TFile) || file.extension !== 'md') return;
				if (this.isFrontmatterReloadSuppressed(file.path)) return;
				// Active editor notes save on every keystroke — reload on close/save via metadata instead.
				if (this.app.workspace.getActiveFile()?.path === file.path && this.isFileOpenInMarkdownEditor(file.path)) {
					return;
				}
				const fm = this.app.metadataCache.getFileCache(file)?.frontmatter as
					| Record<string, unknown>
					| undefined;
				if (!this.fileHasTimerFrontmatter(fm) && !this.timeData.has(file.path)) return;
				this.scheduleTimerEntryReload(file.path, 0);
			}),
		);

		// Also invalidate on file deletion/rename
		this.registerEvent(
			this.app.vault.on('delete', (file) => {
				this.invalidateCacheForFile(file.path);
				// Also remove from in-memory timeData
				this.timeData.delete(file.path);
				this.timerFrontmatterCandidates.delete(file.path);
			})
		);

		this.registerEvent(
			this.app.vault.on('rename', (file, oldPath) => {
				this.invalidateCacheForFile(oldPath);
				this.timeData.delete(oldPath);
				this.timerFrontmatterCandidates.delete(oldPath);
			})
		);

		// Timer code block processors (primary + legacy aliases)
		const timerBlock = this.processTimerCodeBlock.bind(this);
		const reportBlock = this.processReportCodeBlock.bind(this);
		this.registerMarkdownCodeBlockProcessor("fulcrum-timer", timerBlock);
		this.registerMarkdownCodeBlockProcessor("fulcrum-timer-report", reportBlock);
		this.registerMarkdownCodeBlockProcessor("lapse", timerBlock);
		this.registerMarkdownCodeBlockProcessor("lapse-report", reportBlock);
		// Register inline code processor for timer template buttons
		this.registerMarkdownPostProcessor((el, ctx) => {
			// Find all code elements that are not inside code blocks
			const codeElements = el.querySelectorAll('code:not(pre code)');
			codeElements.forEach((codeEl) => {
				if (codeEl instanceof HTMLElement) {
					const text = codeEl.textContent || '';
					if (text.startsWith("fulcrum-timer:") || text.startsWith("lapse:")) {
						const templateName = text.startsWith("fulcrum-timer:")
						? text.substring("fulcrum-timer:".length)
						: text.substring("lapse:".length);
						// Only process if not already processed (check if parent is a button)
						if (!codeEl.parentElement?.classList.contains("fulcrum-timer-button")) {
							this.processLapseButton(codeEl, templateName, ctx).catch(err => {
								console.error('Error processing lapse button:', err);
							});
						}
					}
				}
			});
		});

		// Embedded panels are mounted from Project Manager Time mode (no standalone view leaves).

		// Add command to insert timer
		this.addCommand({
			id: 'fulcrum-timer-insert',
			name: 'Add time tracker',
			editorCallback: (editor) => {
				editor.replaceSelection(`\`\`\`${FULCRUM_TIMER_CODE_BLOCK_LANG}\n\n\`\`\``);
			},
			hotkeys: []
		});

		// Add command to insert timer and auto-start it
		this.addCommand({
			id: 'fulcrum-timer-insert-start',
			name: 'Add and start time tracker',
			editorCallback: async (editor, view) => {
				const file = view.file;
				if (!file) return;
				
				const filePath = file.path;
				
				editor.replaceSelection(`\`\`\`${FULCRUM_TIMER_CODE_BLOCK_LANG}\n\n\`\`\``);
				
				// Create the timer entry in memory
				if (!this.timeData.has(filePath)) {
					this.timeData.set(filePath, {
						entries: [],
						totalTimeTracked: 0
					});
				}
				
				const pageData = this.timeData.get(filePath)!;
				
				// Check if there's already an active timer
				const hasActiveTimer = pageData.entries.some(e => e.startTime !== null && e.endTime === null);
				
				if (!hasActiveTimer) {
					// Get default label
					const label = await this.getDefaultLabel(filePath);
					const now = entryTimestampNow();
					const entryIndex = pageData?.entries.length || 0;
					
					// Create new timer entry with stable ID matching loaded format
					const newEntry: TimeEntry = {
						id: newTimerEntryId(),
						label: label,
						startTime: now,
						endTime: null,
						duration: 0,
						isPaused: false,
						tags: this.getDefaultTags()
					};
					
					pageData.entries.push(newEntry);
					
					await this.persistTimerStartToNote(filePath);
					
					// Update sidebar
					this.refreshActivityPanel();
				}
				
				// Switch to reading mode so the widget appears immediately
				const activeLeaf = this.app.workspace.activeLeaf;
				if (activeLeaf && activeLeaf.view.getViewType() === 'markdown') {
					const state = activeLeaf.view.getState();
					await activeLeaf.setViewState({
						type: 'markdown',
						// @ts-ignore - state has mode property
						state: { ...state, mode: 'preview' }
					});
				}
			},
			hotkeys: []
		});

		// Add command to quick-start timer in current note
		this.addCommand({
			id: 'fulcrum-timer-toggle',
			name: 'Quick start timer',
			editorCallback: async (editor, view) => {
				const file = view.file;
				if (!file) return;
				
				const filePath = file.path;
				
				// Check if there's already an active timer
				const pageData = this.timeData.get(filePath);
				const hasActiveTimer = pageData?.entries.some(e => e.startTime !== null && e.endTime === null);
				
				if (hasActiveTimer) {
					pageData!.entries = normalizeTimerEntries(pageData!.entries);
					await this.stopAllActiveEntriesInFile(filePath);
					this.refreshActivityPanel();
				} else {
					// Start a new timer
					const label = await this.getDefaultLabel(filePath);
					const now = entryTimestampNow();
					const entryIndex = pageData?.entries.length || 0;
					const newEntry: TimeEntry = {
						id: newTimerEntryId(),
						label: label,
						startTime: now,
						endTime: null,
						duration: 0,
						isPaused: false,
						tags: this.getDefaultTags()
					};
					
					if (!this.timeData.has(filePath)) {
						this.timeData.set(filePath, {
							entries: [],
							totalTimeTracked: 0
						});
					}
					
					const data = this.timeData.get(filePath)!;
					data.entries.push(newEntry);
					
					await this.persistTimerStartToNote(filePath);
					
					// Update sidebar
					this.refreshActivityPanel();
				}

				this.refreshTimerWidgetsForFile(filePath);
			}
		});

		// Add command to show active timers leaf
		this.addCommand({
			id: 'fulcrum-timer-show-activity',
			name: 'Show active timers',
			callback: () => {
				this.activateView();
			}
		});

		// Add command to show reports view
		this.addCommand({
			id: 'fulcrum-timer-show-sessions',
			name: 'Show time reports',
			callback: () => {
				this.activateReportsView();
			}
		});

		// Add command to show quick start panel
		this.addCommand({
			id: 'fulcrum-timer-show-quick-start',
			name: 'Show quick start',
			callback: () => {
				this.activateButtonsView();
			}
		});

		this.addCommand({
			id: 'fulcrum-timer-show-calendar',
			name: 'Show calendar',
			callback: () => {
				this.activateCalendarView();
			}
		});

		// Add command to insert lapse button
		this.addCommand({
			id: 'insert-fulcrum-timer-button',
			name: 'Insert template button',
			editorCallback: (editor) => {
				new TimerButtonModal(this.app, this, (templateName) => {
					editor.replaceSelection(`\`${FULCRUM_TIMER_CODE_BLOCK_LANG}:${templateName}\``);
				}).open();
			}
		});


		// Status bar setup
		if (this.settings.showStatusBar) {
			this.statusBarItem = this.addStatusBarItem();
			this.statusBarItem.addClass('fulcrum-timer-status-bar');
			this.updateStatusBar();
			// Update status bar every second
			this.statusBarUpdateInterval = window.setInterval(() => {
				this.updateStatusBar();
			}, 1000);
		}

		this.syncLongRunningReminder();
		this.register(() => this.stopLongRunningReminder());

		const totalLoadTime = Date.now() - pluginStartTime;
		console.log(`Fulcrum timer: Plugin loaded in ${totalLoadTime}ms`);

	}


	templateDataToPublic(data: TemplateData): QuickStartItemPublic {
		return {
			kind: data.kind,
			templatePath: data.template?.path ?? null,
			templateName: data.templateName,
			project: data.project,
			projectColor: data.projectColor,
			groupValue: data.groupValue,
			projectSourcePath: data.projectSourcePath ?? null,
			area: data.area ?? null,
			timerDescription: data.timerDescription ?? null
		};
	}

	fromPublicQuickStartItem(item: QuickStartItemPublic): TemplateData | null {
		let template: TFile | null = null;
		if (item.kind === 'template') {
			if (!item.templatePath) return null;
			const f = this.app.vault.getAbstractFileByPath(item.templatePath);
			if (!(f instanceof TFile)) return null;
			template = f;
		}
		return {
			kind: item.kind,
			template,
			templateName: item.templateName,
			project: item.project,
			projectColor: item.projectColor,
			groupValue: item.groupValue,
			projectSourcePath: item.projectSourcePath ?? null,
			area: item.area,
			timerDescription: item.timerDescription
		};
	}

	async executeQuickStartPublic(item: QuickStartItemPublic): Promise<void> {
		const data = this.fromPublicQuickStartItem(item);
		if (!data) {
			throw new Error("Fulcrum timer: invalid quick start item (kind 'template' requires a valid templatePath)");
		}
		if (data.kind === 'project') {
			if (!data.project) {
				throw new Error('Fulcrum timer: project quick start item is missing project');
			}
			await this.createQuickStartFromProject(data.project, data.projectSourcePath ?? null);
			return;
		}
		if (!data.template) {
			throw new Error("Fulcrum timer: template quick start item is missing template file");
		}
		await this.createQuickStartFromTemplateFile(data.template, data.templateName);
	}

	invalidateQuickStartCachesForIntegration(): void {
		this.refreshQuickStartPanel();
	}

	/**
	 * Fulcrum / integration: same behavior as the "Quick start timer" editor command, callable by path.
	 * Starts a running entry or stops the active one; optional project/title hints for YAML and labels.
	 */
	async runStartTimerInNoteFromApi(
		notePath: string,
		options?: { projectName?: string | null; noteTitle?: string | null },
	): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(notePath);
		if (!file || !(file instanceof TFile)) {
			throw new Error(`Fulcrum timer: note not found: ${notePath}`);
		}
		await this.loadEntriesFromFrontmatter(notePath);
		let pageData = this.timeData.get(notePath);
		if (!pageData) {
			pageData = { entries: [], totalTimeTracked: 0 };
			this.timeData.set(notePath, pageData);
		}
		pageData.entries = normalizeTimerEntries(pageData.entries);
		const hasActiveTimer = pageData.entries.some(
			(e) => e.startTime !== null && e.endTime === null,
		);
		if (hasActiveTimer) {
			await this.stopAllActiveEntriesInFile(notePath);
			this.refreshActivityPanel();
			this.refreshTimerWidgetsForFile(notePath);
			return;
		}
		const titleHint = options?.noteTitle?.trim();
		const label =
			titleHint && titleHint.length > 0 ? titleHint : await this.getDefaultLabel(notePath);
		const now = entryTimestampNow();
		const entryIndex = pageData.entries.length;
		const newEntry: TimeEntry = {
			id: newTimerEntryId(),
			label,
			startTime: now,
			endTime: null,
			duration: 0,
			isPaused: false,
			tags: this.getDefaultTags(),
		};
		pageData.entries.push(newEntry);
		const project = options?.projectName?.trim();
		await this.runWithFrontmatterReloadSuppressed(notePath, async () => {
			if (project) {
				await this.mergeProjectIntoFrontmatter(notePath, project);
			}
			await this.updateFrontmatter(notePath);
			await this.addDefaultTagToNote(notePath);
			await this.ensureFulcrumTimerCodeBlockInNote(notePath);
		});
		this.refreshActivityPanel();
		this.refreshTimerWidgetsForFile(notePath);
		await this.maybeSetTaskInProgressOnTimerStart(notePath);
	}

	/** When a timer starts on a task note, move open tasks to the in-progress status. */
	private async maybeSetTaskInProgressOnTimerStart(notePath: string): Promise<void> {
		const settings = this.host.settings;
		const inProgress = resolveInProgressStatus(settings);
		if (!inProgress) return;

		const task = this.host.vaultIndex
			.getSnapshot()
			.tasks.find((t) => t.source === "taskNote" && t.file.path === notePath);
		if (!task || taskIsDone(task, settings)) return;
		if (normalizeStatusKey(task.status ?? "") === normalizeStatusKey(inProgress)) return;

		try {
			await applyTaskStatusChange(this.app, task, settings, inProgress);
			this.host.vaultIndex.patchIndexedTask(task, {status: inProgress, completedDate: undefined});
			this.host.vaultIndex.scheduleRebuild();
		} catch (e) {
			console.error("Fulcrum: could not set in-progress on timer start", e);
		}
	}

	/** Write running timer to note YAML without metadata-cache reload clobbering in-memory state. */
	private async persistTimerStartToNote(filePath: string): Promise<void> {
		await this.runWithFrontmatterReloadSuppressed(filePath, async () => {
			await this.updateFrontmatter(filePath);
			await this.addDefaultTagToNote(filePath);
		});
	}

	private isFrontmatterReloadSuppressed(filePath: string): boolean {
		return (this.frontmatterReloadSuppressCounts.get(filePath) ?? 0) > 0;
	}

	private isFileOpenInMarkdownEditor(path: string): boolean {
		let open = false;
		this.app.workspace.iterateAllLeaves((leaf) => {
			const view = leaf.view;
			if (view instanceof MarkdownView && view.file?.path === path) open = true;
		});
		return open;
	}

	private scheduleTimerEntryReload(filePath: string, delayMs = 800): void {
		if (this.daybook) return; // entries aren't in the note: nothing to reload when it changes
		const existing = this.timerEntryReloadHandles.get(filePath);
		if (existing != null) window.clearTimeout(existing);
		const id = window.setTimeout(() => {
			this.timerEntryReloadHandles.delete(filePath);
			void this.loadEntriesFromFrontmatter(filePath).then(() => {
				this.updateStatusBar();
				this.refreshTimerWidgetsForFile(filePath);
				this.host.bumpTimerRevision?.();
			});
		}, delayMs);
		this.timerEntryReloadHandles.set(filePath, id);
	}

	private beginSuppressFrontmatterReload(filePath: string): void {
		this.frontmatterReloadSuppressCounts.set(
			filePath,
			(this.frontmatterReloadSuppressCounts.get(filePath) ?? 0) + 1,
		);
	}

	private endSuppressFrontmatterReload(filePath: string): void {
		const next = (this.frontmatterReloadSuppressCounts.get(filePath) ?? 1) - 1;
		if (next <= 0) {
			this.frontmatterReloadSuppressCounts.delete(filePath);
		} else {
			this.frontmatterReloadSuppressCounts.set(filePath, next);
		}
	}

	private async runWithFrontmatterReloadSuppressed<T>(
		filePath: string,
		fn: () => Promise<T>,
	): Promise<T> {
		this.beginSuppressFrontmatterReload(filePath);
		try {
			return await fn();
		} finally {
			this.endSuppressFrontmatterReload(filePath);
		}
	}

	private registerTimerWidgetRefresh(filePath: string, callback: () => void): () => void {
		let callbacks = this.timerWidgetRefreshCallbacks.get(filePath);
		if (!callbacks) {
			callbacks = new Set();
			this.timerWidgetRefreshCallbacks.set(filePath, callbacks);
		}
		const bucket = callbacks;
		bucket.add(callback);
		const registry = this.timerWidgetRefreshCallbacks;
		return () => {
			bucket.delete(callback);
			if (bucket.size === 0) {
				registry.delete(filePath);
			}
		};
	}

	private refreshTimerWidgetsForFile(filePath: string): void {
		const callbacks = this.timerWidgetRefreshCallbacks.get(filePath);
		if (!callbacks?.size) return;
		for (const callback of callbacks) {
			callback();
		}
	}

	/**
	 * If the note has no timer fence yet, append an empty ```fulcrum-timer block so Reading/Live
	 * Preview shows the timer UI (companion header play, project note, etc.).
	 */
	private async ensureFulcrumTimerCodeBlockInNote(filePath: string): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(filePath);
		if (!file || !(file instanceof TFile)) return;
		let content = await this.app.vault.read(file);
		if (FULCRUM_TIMER_FENCE_RE.test(content)) {
			if (/```[\t ]*lapse\b/im.test(content) && !/```[\t ]*fulcrum-timer\b/im.test(content)) {
				content = content.replace(/```[\t ]*lapse\b/gim, `\`\`\`${FULCRUM_TIMER_CODE_BLOCK_LANG}`);
				await this.app.vault.modify(file, content);
			}
			return;
		}
		await this.app.vault.modify(file, content.replace(/\s*$/, "") + FULCRUM_TIMER_FENCE_SNIPPET);
	}

	async mergeProjectIntoFrontmatter(filePath: string, projectName: string): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(filePath);
		if (!file || !(file instanceof TFile)) return;
		const key = this.settings.projectKey;
		const content = await this.app.vault.read(file);
		const fmMatch = content.match(/^---\n([\s\S]*?)\n---/);
		if (!fmMatch) return;
		const lines = fmMatch[1].split("\n");
		let replaced = false;
		const newLines = lines.map((line) => {
			const t = line.trim();
			if (t.startsWith(`${key}:`)) {
				replaced = true;
				return `${key}: ${JSON.stringify(projectName)}`;
			}
			return line;
		});
		if (!replaced) {
			newLines.push(`${key}: ${JSON.stringify(projectName)}`);
		}
		const newContent = content.replace(/^---\n[\s\S]*?\n---/, `---\n${newLines.join("\n")}\n---`);
		await this.app.vault.modify(file, newContent);
	}

	/** Short Daybook sync note for the status bar; empty when everything is fine. */
	private daybookStatusText(): string {
		if (!this.daybook) return '';
		const st = this.daybookStatus;
		switch (st.state) {
			case 'offline': return st.pending ? `Daybook offline, ${st.pending} pending` : 'Daybook offline';
			case 'auth': return 'Daybook token rejected';
			case 'unconfigured': return st.pending ? `Daybook not set up, ${st.pending} pending` : 'Daybook not set up';
			default: return '';
		}
	}

	updateStatusBar() {
		if (!this.settings.showStatusBar || !this.statusBarItem) {
			return;
		}

		// Find all active timers (in Daybook mode from the mirror, which also has timers on reminders)
		const activeTimers: Array<{ filePath: string; entry: TimeEntry }> = [];
		if (this.daybook) {
			for (const r of this.daybook.running()) activeTimers.push({filePath: r.key, entry: r.entry});
		} else {
			for (const [filePath, pageData] of this.timeData) {
				for (const entry of pageData.entries) {
					if (entry.startTime !== null && entry.endTime === null) {
						activeTimers.push({ filePath, entry });
					}
				}
			}
		}

		const sync = this.daybookStatusText();
		if (activeTimers.length === 0) {
			if (sync) {
				this.statusBarItem.setText(sync);
				this.statusBarItem.show();
			} else {
				this.statusBarItem.setText('');
				this.statusBarItem.hide();
			}
		} else if (activeTimers.length === 1) {
			// Single timer: "{Time Entry Name} - {elapsed time}"
			const { entry } = activeTimers[0];
			const elapsed = this.getActiveEntryElapsedMs(entry);
			const timeText = this.formatTimeForTimerDisplay(elapsed);
			this.statusBarItem.setText(`${entry.label} - ${timeText}${sync ? ` · ${sync}` : ''}`);
			this.statusBarItem.show();
		} else {
			// Multiple timers: "{2} timers - {total elapsed time}"
			let totalElapsed = 0;
			for (const { entry } of activeTimers) {
				totalElapsed += this.getActiveEntryElapsedMs(entry);
			}
			const timeText = this.formatTimeForTimerDisplay(totalElapsed);
			this.statusBarItem.setText(`${activeTimers.length} timers - ${timeText}${sync ? ` · ${sync}` : ''}`);
			this.statusBarItem.show();
		}
	}

	async loadEntriesFromFrontmatter(filePath: string): Promise<void> {
		if (this.daybook) {
			await this.daybook.ensureLoaded();
			return;
		}
		const file = this.app.vault.getAbstractFileByPath(filePath);
		if (!file || !(file instanceof TFile)) return;
		try {
			const previous = this.timeData.get(filePath);
			const activeInMemory =
				previous?.entries.filter((e) => e.startTime != null && e.endTime == null) ?? [];
			const completedInMemory =
				previous?.entries.filter((e) => e.startTime != null && e.endTime != null) ?? [];
			const fm = (this.app.metadataCache.getFileCache(file)?.frontmatter ?? {}) as Record<string, unknown>;
			let entries = readTimerEntriesFromFm(fm, this.settings, filePath);
			entries = applyCompletedMemoryOverrides(entries, completedInMemory);
			for (const active of activeInMemory) {
				if (active.startTime == null) continue;
				// Frontmatter never round-trips entry ids or millisecond precision, so
				// match by id first, then by second-precision startTime, then the single
				// running session on each side (±5 changes startTime and regenerates id).
				let idx = active.id
					? entries.findIndex((e) => e.id === active.id)
					: -1;
				if (idx < 0) {
					idx = entries.findIndex(
						(e) =>
							e.endTime == null &&
							sameEntryTimestamp(e.startTime, active.startTime),
					);
				}
				if (idx < 0 && activeInMemory.length === 1) {
					const runningFm = entries.filter((e) => e.endTime == null);
					if (runningFm.length === 1) {
						idx = entries.indexOf(runningFm[0]!);
					}
				}
				if (idx >= 0) {
					const fmEntry = entries[idx]!;
					if (fmEntry.endTime == null) {
						// In-memory running entry wins over metadata cache (± adjustments, cache lag).
						entries[idx] = {
							...fmEntry,
							id: active.id || fmEntry.id,
							startTime: active.startTime,
							duration: active.duration,
							isPaused: active.isPaused,
							label: active.label,
							tags: active.tags,
						};
					}
					// endTime set: the note says this session was stopped (other device,
					// widget, manual edit) — drop the stale in-memory active copy.
					continue;
				}
				entries.push(active);
			}
			entries = normalizeTimerEntries(entries);
			const projectRaw = fm[this.settings.projectKey];
			const project = typeof projectRaw === 'string' ? projectRaw : null;
			const totalTimeTracked = entries
				.filter((e) => e.endTime !== null)
				.reduce((sum, e) => sum + e.duration, 0);
			this.timeData.set(filePath, { entries, totalTimeTracked });
			this.entryCache[filePath] = {
				lastModified: file.stat.mtime,
				entries,
				project,
				totalTime: totalTimeTracked,
			};
			// Never write the note from the reload path: a reload-triggered write fires
			// another metadata change and can loop. Normalized entries are persisted by
			// the next user-initiated start/stop/adjust write instead.
		} catch (error) {
			console.error('Error loading entries from frontmatter:', error);
		}
	}


	getDefaultTags(): string[] {
		const defaultTag = this.settings.defaultTagOnTimeEntries.trim();
		if (defaultTag) {
			// Remove # if present, we'll add it when displaying
			const tag = defaultTag.startsWith('#') ? defaultTag.substring(1) : defaultTag;
			return [tag];
		}
		return [];
	}

	async addDefaultTagToNote(filePath: string): Promise<void> {
		const defaultTag = this.settings.defaultTagOnNote.trim();
		if (!defaultTag) {
			return;
		}

		const file = this.app.vault.getAbstractFileByPath(filePath);
		if (!file || !(file instanceof TFile)) {
			return;
		}

		try {
			const content = await this.app.vault.read(file);
			const frontmatterRegex = /^---\n([\s\S]*?)\n---/;
			const match = content.match(frontmatterRegex);

			// Normalize tag (remove # if present, we'll add it in frontmatter)
			const tagName = this.normalizeTagValue(defaultTag);
			if (!tagName) {
				return;
			}

			if (match) {
				// Existing frontmatter - make sure tags block includes the default tag
				const frontmatter = match[1];
				const lines = frontmatter.split('\n');
				const tagsLineIndex = lines.findIndex(line => line.trim().toLowerCase().startsWith('tags:'));

				let existingTags: string[] = [];
				let indent = '';
				let replaceCount = 0;

				if (tagsLineIndex >= 0) {
					const parsed = this.parseTagsBlock(lines, tagsLineIndex);
					existingTags = parsed.tags;
					indent = parsed.indent;
					replaceCount = parsed.endIndex - tagsLineIndex;
				}

				const normalizedExisting = existingTags
					.map(tag => this.normalizeTagValue(tag))
					.filter(tag => tag.length > 0);

				const tagSet = new Set(normalizedExisting);
				const tagAlreadyPresent = tagSet.has(tagName);
				tagSet.add(tagName);

				if (!tagAlreadyPresent || tagsLineIndex < 0) {
					const combinedTags = Array.from(tagSet);
					const newTagsLine = `${indent}tags: [${combinedTags.map(t => `"${t}"`).join(', ')}]`;

					if (tagsLineIndex >= 0) {
						lines.splice(tagsLineIndex, Math.max(replaceCount, 1), newTagsLine);
					} else {
						lines.unshift(newTagsLine);
					}

					const newFrontmatter = lines.join('\n');
					const newContent = content.replace(frontmatterRegex, `---\n${newFrontmatter}\n---`);
					await this.app.vault.modify(file, newContent);
				}
			} else {
				// No frontmatter, create it with tag
				const newContent = `---\ntags: ["${tagName}"]\n---\n\n${content}`;
				await this.app.vault.modify(file, newContent);
			}
		} catch (error) {
			console.error('Error adding tag to note:', error);
		}
	}

	private normalizeTagValue(tag: string): string {
		let value = tag.trim();
		if (value.startsWith('#')) {
			value = value.substring(1);
		}
		return value;
	}

	private parseTagsBlock(lines: string[], startIndex: number) {
		const result = {
			tags: [] as string[],
			indent: '',
			endIndex: startIndex + 1
		};

		const line = lines[startIndex];
		const indentMatch = line.match(/^(\s*)/);
		result.indent = indentMatch ? indentMatch[1] : '';

		const trimmed = line.trim();
		const afterColon = trimmed.replace(/^tags:\s*/i, '');

		const cleanTagValue = (value: string) => value.trim().replace(/^["'#]+|["'#]+$/g, '');

		if (afterColon.startsWith('[')) {
			const closeBracket = afterColon.lastIndexOf(']');
			if (closeBracket > 0) {
				const inside = afterColon.substring(afterColon.indexOf('[') + 1, closeBracket);
				result.tags.push(
					...inside
						.split(',')
						.map(v => cleanTagValue(v))
						.filter(v => v.length > 0)
				);
			}
			return result;
		}

		if (afterColon) {
			result.tags.push(
				...afterColon
					.split(',')
					.map(v => cleanTagValue(v))
					.filter(v => v.length > 0)
			);
			return result;
		}

		let idx = startIndex + 1;
		while (idx < lines.length) {
			const nextLine = lines[idx];
			if (!nextLine.trim()) {
				idx++;
				continue;
			}
			const nextIndent = nextLine.length - nextLine.trimStart().length;
			if (nextIndent <= result.indent.length) {
				break;
			}
			const nextTrimmed = nextLine.trim();
			if (nextTrimmed.startsWith('-')) {
				const value = cleanTagValue(nextTrimmed.substring(1));
				if (value) {
					result.tags.push(value);
				}
			}
			idx++;
		}

		result.endIndex = Math.max(idx, startIndex + 1);
		return result;
	}

	async getDefaultLabel(filePath: string): Promise<string> {
		const settings = this.settings;
		const fallback = () => this.labelFallbackForNote(filePath);
		
		if (settings.defaultLabelType === 'freeText') {
			const configured = settings.defaultLabelText?.trim();
			return configured || fallback();
		} else if (settings.defaultLabelType === 'frontmatter') {
			const file = this.app.vault.getAbstractFileByPath(filePath);
			if (!file || !(file instanceof TFile)) {
				return fallback();
			}
			
			try {
				const content = await this.app.vault.read(file);
				const frontmatterRegex = /^---\n([\s\S]*?)\n---/;
				const match = content.match(frontmatterRegex);
				
				if (match) {
					const frontmatter = match[1];
					const key = settings.defaultLabelFrontmatterKey;
					const lines = frontmatter.split('\n');
					
					// Look for the key
					for (let i = 0; i < lines.length; i++) {
						const line = lines[i].trim();
						
						// Check if this line starts with the key
						if (line.startsWith(`${key}:`)) {
							// Get the value on the same line
							let value = line.replace(new RegExp(`^${key}:\\s*`), '').trim();
							
							// If empty, check next line for array item
							if (!value && i + 1 < lines.length) {
								const nextLine = lines[i + 1].trim();
								if (nextLine.startsWith('-')) {
									value = nextLine.replace(/^-\s*/, '').trim();
								}
							}
							
							if (value) {
								// Normalize: remove quotes, brackets, etc.
								value = value.replace(/^["']+|["']+$/g, ''); // Remove all surrounding quotes
								value = value.replace(/\[\[|\]\]/g, ''); // Remove [[ and ]]
								value = value.replace(/^[-*•]\s*/, ''); // Remove bullets
								value = value.trim();
								
								if (value) {
									return value;
								}
							}
							break;
						}
					}
				}
			} catch (error) {
				console.error('Error reading frontmatter for default label:', error);
			}
			
			return fallback();
		} else if (settings.defaultLabelType === 'fileName') {
			return this.noteTitleForLabel(filePath);
		}
		
		return fallback();
	}

	private noteTitleForLabel(filePath: string): string {
		const file = this.app.vault.getAbstractFileByPath(filePath);
		if (!file || !(file instanceof TFile)) {
			return 'Timer';
		}
		let fileName = file.basename || 'Timer';
		if (this.settings.removeTimestampFromFileName) {
			fileName = this.removeTimestampFromFileName(fileName);
		}
		return fileName;
	}

	private readFrontmatterScalar(file: TFile, key: string): string | null {
		const trimmedKey = key.trim();
		if (!trimmedKey) return null;
		const fm = this.app.metadataCache.getFileCache(file)?.frontmatter as
			| Record<string, unknown>
			| undefined;
		if (!fm) return null;
		const raw = fm[trimmedKey];
		if (typeof raw !== 'string' || !raw.trim()) return null;
		const value = raw.replace(/\[\[|\]\]/g, '').replace(/^["']+|["']+$/g, '').trim();
		return value || null;
	}

	/**
	 * What a timer on a note is called when nothing else is set: the note's entry field (`entry`), else its
	 * `title`, else its file name. Never the project: that's shown beside the entry, not as its name.
	 */
	private labelFallbackForNote(filePath: string): string {
		const file = this.app.vault.getAbstractFileByPath(filePath);
		if (file instanceof TFile) {
			const entry = this.readFrontmatterScalar(file, this.settings.quickStartEntryKey);
			if (entry) return entry;
			const title = this.readFrontmatterScalar(file, "title");
			if (title) return title;
		}
		return this.noteTitleForLabel(filePath);
	}

	removeTimestampFromFileName(fileName: string): string {
		// Remove various timestamp patterns from filename
		// Patterns to match:
		// - ISO: 2024-01-07T18:30:00, 2024-01-07T18:30:00Z, 2024-01-07T18:30:00.000Z
		// - Obsidian: 2024-01-07, 20240107
		// - Dataview: 2024-01-07, 2024/01/07
		// - YYYYMMDD-HHMMSS: 20240107-183000, 20240107-1830
		// - Other: 2024-01-07 18:30, 2024-01-07_18:30, etc.
		
		let result = fileName;
		
		// Pattern 1: YYYYMMDD-HHMMSS or YYYYMMDD-HHMM (at start or after separator)
		result = result.replace(/(?:^|[-_\s])(\d{8})-(\d{4,6})(?:[-_\s]|$)/g, '');
		
		// Pattern 2: ISO format with T separator: YYYY-MM-DDTHH:MM:SS or variations
		result = result.replace(/(?:^|[-_\s])(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}(?::\d{2})?(?:\.\d{3})?)(?:Z|[-+]\d{2}:\d{2})?(?:[-_\s]|$)/gi, '');
		
		// Pattern 3: Date with time: YYYY-MM-DD HH:MM or YYYY-MM-DD_HH:MM
		result = result.replace(/(?:^|[-_\s])(\d{4}-\d{2}-\d{2})[-_\s](\d{2}:\d{2}(?::\d{2})?)(?:[-_\s]|$)/g, '');
		
		// Pattern 4: Date only: YYYY-MM-DD or YYYY/MM/DD or YYYYMMDD (at start or after separator)
		result = result.replace(/(?:^|[-_\s])(\d{4}[-/]?\d{2}[-/]?\d{2})(?:[-_\s]|$)/g, '');
		
		// Pattern 5: Time only: HH:MM:SS or HH:MM (standalone or after separator)
		result = result.replace(/(?:^|[-_\s])(\d{2}:\d{2}(?::\d{2})?)(?:[-_\s]|$)/g, '');
		
		// Clean up multiple consecutive separators
		result = result.replace(/[-_\s]{2,}/g, ' ');
		
		// Clean up leading/trailing separators
		result = result.replace(/^[-_\s]+|[-_\s]+$/g, '');
		
		// Trim whitespace
		result = result.trim();
		
		// If result is empty after removing timestamp, return original
		return result || fileName;
	}

	patternToRegex(pattern: string): RegExp {
		// Normalize path separators to forward slash
		pattern = pattern.replace(/\\/g, '/');
		
		// Escape regex special characters except * and /
		pattern = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&');
		
		// Convert glob wildcards:
		// ** = match anything including / (use placeholder to avoid conflict)
		pattern = pattern.replace(/\*\*/g, '<<<DOUBLESTAR>>>');
		// * = match anything except /
		pattern = pattern.replace(/\*/g, '[^/]*');
		// Replace placeholder with regex for **
		pattern = pattern.replace(/<<<DOUBLESTAR>>>/g, '.*');
		
		return new RegExp('^' + pattern);
	}

	isFileExcluded(filePath: string): boolean {
		if (this.settings.excludedFolders.length === 0) {
			return false;
		}
		
		// Normalize path separators to forward slash
		const normalizedPath = filePath.replace(/\\/g, '/');
		
		return this.settings.excludedFolders.some(pattern => {
			if (!pattern.trim()) return false;
			const regex = this.patternToRegex(pattern);
			return regex.test(normalizedPath);
		});
	}

	async getProjectFromFrontmatter(filePath: string): Promise<string | null> {
		const file = this.app.vault.getAbstractFileByPath(filePath);
		if (!file || !(file instanceof TFile)) {
			return null;
		}
		
		try {
			const content = await this.app.vault.read(file);
			const frontmatterRegex = /^---\n([\s\S]*?)\n---/;
			const match = content.match(frontmatterRegex);
			
			if (!match) {
				return null;
			}
			
			const frontmatter = match[1];
			const key = this.settings.projectKey;
			const lines = frontmatter.split('\n');
			
			// Look for the key
			for (let i = 0; i < lines.length; i++) {
				const line = lines[i].trim();
				
				// Check if this line starts with the key
				if (line.startsWith(`${key}:`)) {
					// Get the value on the same line
					let value = line.replace(new RegExp(`^${key}:\\s*`), '').trim();
					
					// If empty, check next line for array item
					if (!value && i + 1 < lines.length) {
						const nextLine = lines[i + 1].trim();
						if (nextLine.startsWith('-')) {
							value = nextLine.replace(/^-\s*/, '').trim();
						}
					}
					
					if (value) {
						// Normalize: remove quotes, brackets, etc.
						value = value.replace(/^["']+|["']+$/g, ''); // Remove all surrounding quotes
						value = value.replace(/\[\[|\]\]/g, ''); // Remove [[ and ]]
						value = value.replace(/^[-*•]\s*/, ''); // Remove bullets
						value = value.trim();
						
						if (value) {
							return value;
						}
					}
					break;
				}
			}
		} catch (error) {
			console.error('Error reading frontmatter for project:', error);
		}
		
		return null;
	}

	private pickerHost() {
		return {app: this.app, settings: this.host.settings, vaultIndex: this.host.vaultIndex};
	}

	private addDaybookTimerCommands(): void {
		this.addCommand({
			id: "fulcrum-timer-start-on",
			name: "Start timer on…",
			checkCallback: (checking) => {
				if (!this.control) return false;
				if (!checking) new StartTimerModal({...this.pickerHost(), timer: this}, this.control).open();
				return true;
			},
		});
		this.addCommand({
			id: "fulcrum-timer-start-current-note",
			name: "Start timer on current note",
			checkCallback: (checking) => {
				const file = this.app.workspace.getActiveFile();
				if (!this.control || !(file instanceof TFile) || file.extension !== "md") return false;
				if (!checking) this.control.start({key: file.path, label: this.timerTargetName(file.path)});
				return true;
			},
		});
		this.addCommand({
			id: "fulcrum-timer-stop-running",
			name: "Stop running timer",
			checkCallback: (checking) => {
				if (!this.control?.current()) return false;
				if (!checking) this.control.stop();
				return true;
			},
		});
	}

	/** Project note for a timer key: a note's (see projectPathForNote) or a reminder's, if known here. */
	projectPathForKey(key: string): string | null {
		const live = isReminderTimerKey(key) ? this.reminderProjects.get(key) ?? null : this.projectPathForNote(key);
		return live ?? this.daybook?.storedProject(key) ?? null;
	}

	/** Every Daybook time entry as a segment, with the project note it counts toward (null if none). */
	timeSegments(): Array<TimeSegmentActivity & {projectPath: string | null}> {
		const out: Array<TimeSegmentActivity & {projectPath: string | null}> = [];
		if (!this.daybook) return out;
		for (const key of this.daybook.paths()) {
			const projectPath = this.projectPathForKey(key);
			for (const e of this.daybook.entriesFor(key)) {
				if (e.startTime == null) continue;
				out.push({
					id: e.id,
					key,
					title: e.label?.trim() || this.timerTargetName(key, e),
					startMs: e.startTime,
					endMs: e.endTime,
					projectPath,
				});
			}
		}
		return out;
	}

	/**
	 * Daybook time entries grouped by the project note they count toward. Entries with no known project are
	 * left out. Empty unless time entries live on Daybook.
	 */
	timeSegmentsByProject(): Map<string, TimeSegmentActivity[]> {
		const out = new Map<string, TimeSegmentActivity[]>();
		for (const seg of this.timeSegments()) {
			if (!seg.projectPath) continue;
			const list = out.get(seg.projectPath) ?? [];
			list.push(seg);
			out.set(seg.projectPath, list);
		}
		return out;
	}

	/** Resume work from a stopped entry: a new entry on the same target, labelled `<label>, Continued`. */
	continueTimeSegment(seg: Pick<TimeSegmentActivity, "key" | "id">): void {
		if (!this.control || !this.daybook) return;
		const entry = this.daybook.entriesFor(seg.key).find((e) => e.id === seg.id);
		if (!entry) return;
		this.control.start({
			key: seg.key,
			label: continuedLabel(entry.label?.trim() || this.timerTargetName(seg.key, entry)),
		});
	}

	/** Open the time entry editor for one entry (from an activity feed row). */
	editTimeSegment(seg: Pick<TimeSegmentActivity, "key" | "id">): void {
		if (!this.control || !this.daybook) return;
		const entry = this.daybook.entriesFor(seg.key).find((e) => e.id === seg.id);
		if (!entry) return;
		new TimerEntryModal(this.app, this.control, seg.key, this.timerTargetName(seg.key, entry), entry).open();
	}

	/** The project's color as Fulcrum shows it on task cards (indexed color, else the note's color field). */
	projectAccentCss(projectPath: string | null): string | null {
		if (!projectPath) return null;
		const indexed = this.host.vaultIndex.resolveProjectByPath(projectPath);
		if (indexed?.color) return resolveProjectAccentCss(indexed.color);
		const file = this.app.vault.getAbstractFileByPath(projectPath);
		if (!(file instanceof TFile)) return null;
		const field = this.host.settings.projectColorField?.trim() || "color";
		const raw: unknown = this.app.metadataCache.getFileCache(file)?.frontmatter?.[field];
		return raw != null && String(raw).trim() ? resolveProjectAccentCss(String(raw)) : null;
	}

	/** What to call a timer target: a note's title (frontmatter `title`, else file name); a reminder's label. */
	timerTargetName(key: string, entry?: {label?: string} | null): string {
		if (isReminderTimerKey(key)) return entry?.label?.trim() || "Reminder";
		return this.labelFallbackForNote(key);
	}

	/**
	 * The project note a note's time counts toward, from the metadata cache (no file read, so it can run on
	 * every timer write): a project note counts toward itself, any other note toward the note its project
	 * field links to. Same answer as {@link resolveProjectLink}, which Daybook's one-time import mirrored.
	 */
	projectPathForNote(path: string): string | null {
		if (this.host.vaultIndex.resolveProjectByPath(path)) return path;
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) return null;
		const raw: unknown = this.app.metadataCache.getFileCache(file)?.frontmatter?.[this.settings.projectKey];
		const first = Array.isArray(raw) ? raw[0] : raw;
		if (typeof first !== "string" || !first.trim() || this.isQuickStartPlaceholder(first)) return null;
		const link = first.replace(/\[\[|\]\]/g, "").split("|")[0]!.trim();
		const dest = this.app.metadataCache.getFirstLinkpathDest(link, file.path);
		if (!(dest instanceof TFile)) return null;
		return this.host.vaultIndex.resolveProjectByPath(dest.path)?.file.path ?? dest.path;
	}

	async resolveProjectLink(
		filePath: string,
	): Promise<{ displayName: string; projectPath: string } | null> {
		const projectRaw = await this.getProjectFromFrontmatter(filePath);
		if (!projectRaw || this.isQuickStartPlaceholder(projectRaw)) return null;

		const displayName = this.displayQuickStartLabel(projectRaw);
		const file = this.app.vault.getAbstractFileByPath(filePath);
		const link = projectRaw.replace(/\[\[|\]\]/g, "").trim();
		const dest =
			this.app.metadataCache.getFirstLinkpathDest(
				link,
				file instanceof TFile ? file.path : "",
			) ?? this.app.metadataCache.getFirstLinkpathDest(link, "");
		if (!(dest instanceof TFile)) return null;

		const indexed = this.host.vaultIndex.resolveProjectByPath(dest.path);
		return { displayName, projectPath: indexed?.file.path ?? dest.path };
	}

	async processLapseButton(codeEl: HTMLElement, templateName: string, ctx: MarkdownPostProcessorContext) {
		try {
			// Find the template file
			const templatePath = `${this.settings.timerButtonTemplatesFolder}/${templateName}.md`;
			const templateFile = this.app.vault.getAbstractFileByPath(templatePath);
			
			if (!templateFile || !(templateFile instanceof TFile)) {
				// Template not found - show error
				const errorBtn = document.createElement('button');
				errorBtn.className = 'fulcrum-timer-button fulcrum-timer-button-error';
				errorBtn.textContent = `⚠️ Template not found: ${templateName}`;
				errorBtn.title = `Looking for: ${templatePath}`;
				errorBtn.disabled = true;
				codeEl.replaceWith(errorBtn);
				return;
			}

			// Read template to get project info
			let project: string | null = null;
			try {
				const content = await this.app.vault.read(templateFile);
				// Match frontmatter anywhere in the file (not just at start) to handle Templater code
				const frontmatterRegex = /---\n([\s\S]*?)\n---/;
				const match = content.match(frontmatterRegex);
				
				if (match) {
					const frontmatter = match[1];
					const lines = frontmatter.split('\n');
					
					for (const line of lines) {
						if (line.trim().startsWith(this.settings.projectKey + ':')) {
							project = line.split(':').slice(1).join(':').trim(); // Handle colons in project name
							// Remove quotes and wikilink syntax - use simple string replaceAll
							if (project) {
								// Remove wikilinks
								project = project.replace(/\[\[/g, '').replace(/\]\]/g, '');
							// Remove quotes
							project = project.replace(/^["']+|["']+$/g, '');
							project = project.trim();
						}
						break;
						}
					}
				}
			} catch (error) {
				console.error('Error reading template:', error);
			}

			// Get project color if available
			let projectColor: string | null = null;
			if (project) {
				projectColor = await this.getProjectColor(project);
			}

			// Create button
			const button = document.createElement('button');
			button.className = 'fulcrum-timer-button';
			
			// Build button structure with two lines
			const topLine = document.createElement('div');
			topLine.className = 'fulcrum-timer-button-name';
			topLine.style.display = 'flex';
			topLine.style.justifyContent = 'flex-start';
			topLine.style.alignItems = 'center';
			topLine.style.gap = '8px';
			topLine.style.minWidth = '0'; // Allow truncation
			
			// Title element (will truncate if needed)
			const titleEl = document.createElement('span');
			titleEl.className = 'fulcrum-timer-button-title';
			titleEl.textContent = templateName;
			titleEl.style.overflow = 'hidden';
			titleEl.style.textOverflow = 'ellipsis';
			titleEl.style.whiteSpace = 'nowrap';
			titleEl.style.flex = '1';
			titleEl.style.minWidth = '0';
			topLine.appendChild(titleEl);
			
			// Calculate and display duration if enabled
			if (this.settings.showDurationOnNoteButtons) {
				try {
					const duration = await this.getTemplateButtonDuration(templateName, project);
					if (duration > 0) {
				const durationText = this.formatTimeForButton(duration);
				const durationEl = document.createElement('span');
				durationEl.className = 'fulcrum-timer-button-duration';
				durationEl.textContent = durationText;
				durationEl.style.flexShrink = '0';
				durationEl.style.marginLeft = 'auto';
				topLine.appendChild(durationEl);
					}
				} catch (error) {
					console.error('Error calculating duration:', error);
				}
			}
			button.appendChild(topLine);
			
			if (project) {
				const bottomLine = document.createElement('div');
				bottomLine.className = 'fulcrum-timer-button-project';
				bottomLine.textContent = project;
				button.appendChild(bottomLine);
			}
			
			// Apply project color to left border and project name pill
			if (projectColor) {
				// Color the left border
				button.style.borderLeftColor = projectColor;
				
				// Style the project name pill with solid color background and contrasting text
				if (project) {
					const bottomLine = button.querySelector('.fulcrum-timer-button-project') as HTMLElement;
					if (bottomLine) {
						// Set the pill background to the project color
						bottomLine.style.backgroundColor = projectColor;
						
						// Use contrasting text color (white or black depending on brightness)
						const contrastColor = this.getContrastColor(projectColor);
						bottomLine.style.color = contrastColor;
					}
				}
			}
			
			button.onclick = async () => {
				try {
					await this.createQuickStartFromTemplateFile(templateFile, templateName);
				} catch (error) {
					console.error('Error creating note from template:', error);
				}
			};
			
			// Replace the code element with the button
			codeEl.replaceWith(button);
		} catch (error) {
			console.error('Error processing lapse button:', error);
			// Show error button on failure
			const errorBtn = document.createElement('button');
			errorBtn.className = 'fulcrum-timer-button fulcrum-timer-button-error';
			errorBtn.textContent = `⚠️ Error: ${templateName}`;
			errorBtn.title = `Error processing button: ${error}`;
			errorBtn.disabled = true;
			codeEl.replaceWith(errorBtn);
		}
	}

	// Helper to get contrasting text color for a background color
	getContrastColor(colorValue: string): string {
		const rgb = this.resolveColorValue(colorValue);
		if (!rgb) {
			return '#ffffff';
		}

		// Calculate luminance using W3C relative luminance formula
		const luminance = (0.299 * rgb.r + 0.587 * rgb.g + 0.114 * rgb.b) / 255;

		// Choose black or white based on luminance
		return luminance > 0.5 ? '#000000' : '#ffffff';
	}

	// Ensure we have a hidden element for resolving CSS colors to RGB
	private ensureColorMeasurementElement(): HTMLElement | null {
		if (this.colorMeasurementEl) {
			return this.colorMeasurementEl;
		}

		if (typeof document === 'undefined') {
			return null;
		}

		const el = document.createElement('div');
		el.style.position = 'fixed';
		el.style.width = '1px';
		el.style.height = '1px';
		el.style.opacity = '0';
		el.style.pointerEvents = 'none';
		el.style.zIndex = '-9999';
		document.body.appendChild(el);
		this.colorMeasurementEl = el;
		return el;
	}

	// Resolve a CSS color string to its RGB components
	private resolveColorValue(colorValue: string): { r: number; g: number; b: number } | null {
		const measurementEl = this.ensureColorMeasurementElement();
		if (!measurementEl) {
			return null;
		}

		if (typeof window === 'undefined') {
			return null;
		}

		measurementEl.style.backgroundColor = colorValue;
		const computedColor = window.getComputedStyle(measurementEl).backgroundColor;
		return this.parseRgbString(computedColor);
	}

	private parseRgbString(rgbString: string): { r: number; g: number; b: number } | null {
		const match = rgbString.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
		if (!match || match.length < 4) {
			return null;
		}

		return {
			r: parseInt(match[1], 10),
			g: parseInt(match[2], 10),
			b: parseInt(match[3], 10),
		};
	}

	// Helper to convert hex color to RGBA with opacity
	hexToRGBA(hexColor: string, opacity: number): string | null {
		// Remove # if present
		const hex = hexColor.replace('#', '');
		
		// Handle both 3-digit and 6-digit hex codes
		let r: number, g: number, b: number;
		
		if (hex.length === 3) {
			r = parseInt(hex[0] + hex[0], 16);
			g = parseInt(hex[1] + hex[1], 16);
			b = parseInt(hex[2] + hex[2], 16);
		} else if (hex.length === 6) {
			r = parseInt(hex.substr(0, 2), 16);
			g = parseInt(hex.substr(2, 2), 16);
			b = parseInt(hex.substr(4, 2), 16);
		} else {
			return null;
		}
		
		return `rgba(${r}, ${g}, ${b}, ${opacity})`;
	}

	/** Resolved CSS accent (same mapping as project page / sidebar). */
	async getProjectColor(projectName: string): Promise<string | null> {
		if (!projectName) {
			return null;
		}

		const file = this.app.metadataCache.getFirstLinkpathDest(projectName, "");
		if (!(file instanceof TFile)) {
			return null;
		}

		const indexed = this.host.vaultIndex.resolveProjectByPath(file.path);
		if (indexed?.color?.trim()) {
			return resolveProjectAccentCss(indexed.color);
		}

		const raw = await this.readProjectColorRaw(file);
		return raw ? resolveProjectAccentCss(raw) : null;
	}

	private async readProjectColorRaw(file: TFile): Promise<string | null> {
		try {
			const content = await this.app.vault.read(file);
			const frontmatterRegex = /^---\n([\s\S]*?)\n---/;
			const match = content.match(frontmatterRegex);
			if (!match) {
				return null;
			}

			const configured = this.host.settings.projectColorField.trim() || "color";
			const colorKeys = [configured, "color", "colour", "fulcrum-timer-color"].filter(
				(k, i, arr) => k && arr.indexOf(k) === i,
			);
			const lines = match[1].split("\n");

			for (const key of colorKeys) {
				for (const line of lines) {
					if (!line.trim().startsWith(`${key}:`)) continue;
					let value = line.split(":").slice(1).join(":").trim();
					value = value.replace(/^["']+|["']+$/g, "");
					if (
						value.match(/^#[0-9A-Fa-f]{3,8}$/) ||
						value.match(/^[a-zA-Z]+$/) ||
						value.match(/^var\(/)
					) {
						return value;
					}
				}
			}
		} catch (error) {
			console.error("Error reading project color:", error);
		}
		return null;
	}

	applyProjectAccent(el: HTMLElement, accentCss: string): void {
		applyFulcrumProjectAccent(el, accentCss);
		const fg = preferLightForegroundOnAccentCss(accentCss) ? "#ffffff" : "#1e1e1e";
		el.style.setProperty("--fulcrum-timer-play-fg", fg);
	}

	async processTimerCodeBlock(source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext) {
		const destroy = await this.mountNoteTimerWidget(el, ctx.sourcePath);
		if (!el.isConnected) {
			destroy();
			return;
		}
		ctx.addChild(
			new (class extends MarkdownRenderChild {
				onunload(): void {
					destroy();
				}
			})(el),
		);
	}

	/**
	 * Full timer widget (elapsed display, ± adjust, play/stop, label, and the
	 * entries panel) for a note. Used by the code block and by page headers.
	 * `embedded` drops the standalone card frame so it can sit in a header.
	 */
	async mountNoteTimerWidget(
		el: HTMLElement,
		filePath: string,
		options?: {embedded?: boolean},
	): Promise<() => void> {

		// Load existing entries from frontmatter
		await this.loadEntriesFromFrontmatter(filePath);

		// Get or create page data
		if (!this.timeData.has(filePath)) {
			this.timeData.set(filePath, {
				entries: [],
				totalTimeTracked: 0
			});
		}

		let pageData = this.timeData.get(filePath)!;
		const activeTimer = pageData.entries.find(e => e.startTime !== null && e.endTime === null);

		const container = el.createDiv({
			cls: options?.embedded
				? "fulcrum-timer-container fulcrum-timer-container--embedded"
				: "fulcrum-timer-container",
		});
		
		// Main layout wrapper with two columns
		const mainLayout = container.createDiv({ cls: 'fulcrum-timer-main-layout' });
		
		// LEFT COLUMN: Timer container (timer display + adjust buttons in bordered box)
		const timerContainer = mainLayout.createDiv({ cls: 'fulcrum-timer-timer-container' });
		
		// Timer display
		const timerDisplay = timerContainer.createDiv({ cls: 'fulcrum-timer-timer-display' });
		timerDisplay.setText('--:--');
		
		// Adjust buttons container
		const adjustButtonsContainer = timerContainer.createDiv({ cls: 'fulcrum-timer-adjust-buttons' });
		
		// - button (adjust start time backward)
		const adjustBackBtn = adjustButtonsContainer.createEl('button', { 
			cls: 'fulcrum-timer-btn-adjust',
			text: `-${this.settings.timeAdjustMinutes}`
		});
		adjustBackBtn.disabled = !activeTimer;
		
		// + button (adjust start time forward)
		const adjustForwardBtn = adjustButtonsContainer.createEl('button', { 
			cls: 'fulcrum-timer-btn-adjust',
			text: `+${this.settings.timeAdjustMinutes}`
		});
		adjustForwardBtn.disabled = !activeTimer;
		
		// RIGHT COLUMN: Label/buttons/counters
		const rightColumn = mainLayout.createDiv({ cls: 'fulcrum-timer-right-column' });
		
		// TOP LINE: Label/Input, Stop, Expand
		const topLine = rightColumn.createDiv({ cls: 'fulcrum-timer-top-line' });
		
		// Label display/input - use span when timer is running, input when editable
		let labelDisplay: HTMLElement;
		let labelInput: HTMLInputElement | null = null;
		
		if (activeTimer) {
			// Show as plain text when timer is running
			labelDisplay = topLine.createEl('div', {
				text: activeTimer.label,
				cls: 'fulcrum-timer-label-display-running'
			});
		} else {
			// Show as input when editable
			labelInput = topLine.createEl('input', {
				type: 'text',
				placeholder: 'Timer label...',
				cls: 'fulcrum-timer-label-input'
			}) as HTMLInputElement;
			labelDisplay = labelInput;
		}

		// Play/Stop button
		const playStopBtn = topLine.createEl('button', { cls: 'fulcrum-timer-btn-play-stop' });
		if (activeTimer) {
			setIcon(playStopBtn, 'square');
			playStopBtn.classList.add('fulcrum-timer-btn-stop');
		} else {
			setIcon(playStopBtn, 'play');
			playStopBtn.classList.add('fulcrum-timer-btn-play');
		}

		// Chevron button to toggle panel
		const chevronBtn = topLine.createEl('button', { cls: 'fulcrum-timer-btn-chevron' });
		setIcon(chevronBtn, 'chevron-down');

		// BOTTOM LINE: Entry count | Today total
		const bottomLine = rightColumn.createDiv({ cls: 'fulcrum-timer-bottom-line' });
		
		// Entry count and total time (middle, flexible)
		const summaryLeft = bottomLine.createDiv({ cls: 'fulcrum-timer-summary-left' });
		
		// Today total (right-aligned)
		const todayLabel = bottomLine.createDiv({ cls: 'fulcrum-timer-today-label' });

		// Update timer display and summary
		const updateDisplays = () => {
			const currentPageData = this.timeData.get(filePath) ?? pageData;
			// Find current active timer
			const currentActiveTimer = currentPageData.entries.find(e => e.startTime !== null && e.endTime === null);
			
			// Update button states
			adjustBackBtn.disabled = !currentActiveTimer;
			adjustForwardBtn.disabled = !currentActiveTimer;
			
			// Update timer display
			if (currentActiveTimer && currentActiveTimer.startTime) {
				const elapsed = this.getActiveEntryElapsedMs(currentActiveTimer);
				timerDisplay.setText(this.formatTimeForTimerDisplay(elapsed));
			} else {
				timerDisplay.setText('--:--');
			}

			// Update summary
			const entryCount = currentPageData.entries.length;
			const totalTime = currentPageData.entries.reduce((sum, e) => {
				if (e.endTime !== null) {
					return sum + e.duration;
				} else if (e.startTime !== null) {
					return sum + this.getActiveEntryElapsedMs(e);
				}
				return sum;
			}, 0);
			summaryLeft.setText(`${entryCount} ${entryCount === 1 ? 'entry' : 'entries'}, ${this.formatTimeAsHHMMSS(totalTime)}`);

			const today = new Date();
			today.setHours(0, 0, 0, 0);
			const todayStart = today.getTime();
			const todayTotal = currentPageData.entries.reduce((sum, e) => {
				if (e.startTime && e.startTime >= todayStart) {
					if (e.endTime !== null) {
						return sum + e.duration;
					} else if (e.startTime !== null) {
						return sum + this.getActiveEntryElapsedMs(e);
					}
				}
				return sum;
			}, 0);
			todayLabel.setText(`Today: ${this.formatTimeAsHHMMSS(todayTotal)}`);
		};

		// Initial update
		updateDisplays();

		// Set up interval to update displays if timer is running
		let updateInterval: number | null = null;
		if (activeTimer) {
			updateInterval = window.setInterval(updateDisplays, 1000);
			this.refreshActivityPanel();
		}

		// Adjust start time backward (<<)
		const bindAdjustButton = (btn: HTMLButtonElement, offsetMinutes: number) => {
			const stop = (ev: Event) => {
				ev.preventDefault();
				ev.stopPropagation();
			};
			btn.addEventListener("pointerdown", stop);
			btn.addEventListener("mousedown", stop);
			btn.onclick = async (ev) => {
				stop(ev);
				await this.adjustActiveTimerStart(filePath, offsetMinutes);
				updateDisplays();
			};
		};
		const adjustMinutes = Math.max(1, Number(this.settings.timeAdjustMinutes) || 5);
		bindAdjustButton(adjustBackBtn, -adjustMinutes);
		bindAdjustButton(adjustForwardBtn, adjustMinutes);

		// Collapsible panel for entries cards
		const panel = container.createDiv({ cls: 'fulcrum-timer-panel' });
		panel.style.display = 'none'; // Start collapsed

		// Cards container
		const cardsContainer = panel.createDiv({ cls: 'fulcrum-timer-cards-container' });

		// Render all entries as cards
		this.renderEntryCards(cardsContainer, pageData.entries, filePath, labelDisplay, labelInput);

		// Add button to add new entry
		const addButton = panel.createEl('button', { 
			text: '+ Add Entry', 
			cls: 'fulcrum-timer-btn-add' 
		});

		// Panel toggle
		let isPanelOpen = false;
		chevronBtn.onclick = () => {
			isPanelOpen = !isPanelOpen;
			if (isPanelOpen) {
				panel.style.display = 'block';
				setIcon(chevronBtn, 'chevron-up');
			} else {
				panel.style.display = 'none';
				setIcon(chevronBtn, 'chevron-down');
			}
		};

		// Play/Stop button functionality
		playStopBtn.onclick = async () => {
			// Re-check for active timer in case state changed
			const currentActiveTimer = pageData.entries.find(e => e.startTime !== null && e.endTime === null);
			
			if (currentActiveTimer) {
				// Stop the active timer
				const stopAt = entryTimestampNow();
				if (!currentActiveTimer.isPaused && currentActiveTimer.startTime) {
					currentActiveTimer.duration += (stopAt - currentActiveTimer.startTime);
				}
				currentActiveTimer.endTime = stopAt;
				// Keep startTime for the record
				currentActiveTimer.isPaused = false;

				// Stop update interval
				if (updateInterval) {
					clearInterval(updateInterval);
					updateInterval = null;
				}

				// Update frontmatter
				await this.updateFrontmatter(filePath);

				// Refresh the UI - convert label display back to input
				if (labelInput) {
					labelInput.value = '';
			} else if (labelDisplay) {
				// Convert display to input
				labelDisplay.remove();
				// Insert input after timer display
				labelInput = topLine.createEl('input', {
					type: 'text',
					placeholder: 'Timer label...',
					cls: 'fulcrum-timer-label-input'
				}) as HTMLInputElement;
				// Move input to correct position (after timer, before buttons)
				const playBtn = topLine.querySelector('.fulcrum-timer-btn-play-stop');
				if (playBtn) {
					topLine.insertBefore(labelInput, playBtn);
				}
				labelDisplay = labelInput;
			}
			setIcon(playStopBtn, 'play');
			playStopBtn.classList.remove('fulcrum-timer-btn-stop');
			playStopBtn.classList.add('fulcrum-timer-btn-play');
			updateDisplays(); // Update displays immediately
			this.renderEntryCards(cardsContainer, pageData.entries, filePath, labelDisplay, labelInput);

			// Update activity panel
			this.refreshActivityPanel();
		} else {
			// Start a new timer
			let label = '';
			if (labelInput) {
				label = labelInput.value.trim();
			}
			if (!label) {
				// Get default label based on settings
				label = await this.getDefaultLabel(filePath);
			}
			const now = entryTimestampNow();
			const entryIndex = pageData.entries.length;
			const newEntry: TimeEntry = {
				id: newTimerEntryId(),
				label: label,
				startTime: now,
				endTime: null,
				duration: 0,
				isPaused: false,
				tags: this.getDefaultTags()
			};
			pageData.entries.push(newEntry);

			// Start update interval
			if (!updateInterval) {
				updateInterval = window.setInterval(updateDisplays, 1000);
			}

			// Add default tag to note if configured
			await this.persistTimerStartToNote(filePath);

			// Update UI - convert input to display when timer starts
			// Use the actual label value (from input or default) not just input.value
			if (labelInput) {
				labelInput.remove();
				labelDisplay = topLine.createEl('div', {
					text: label, // Use the resolved label value
					cls: 'fulcrum-timer-label-display-running'
				});
				// Move display to correct position (after timer, before buttons)
				const playBtn = topLine.querySelector('.fulcrum-timer-btn-play-stop');
				if (playBtn) {
					topLine.insertBefore(labelDisplay, playBtn);
				}
				labelInput = null;
			} else if (labelDisplay) {
				// Update existing display - just change the text
				labelDisplay.setText(label);
			} else {
				// Create display if it doesn't exist
				labelDisplay = topLine.createEl('div', {
					text: label,
					cls: 'fulcrum-timer-label-display-running'
				});
				// Move display to correct position
				const playBtn = topLine.querySelector('.fulcrum-timer-btn-play-stop');
				if (playBtn) {
					topLine.insertBefore(labelDisplay, playBtn);
				}
			}
			setIcon(playStopBtn, 'square');
			playStopBtn.classList.remove('fulcrum-timer-btn-play');
			playStopBtn.classList.add('fulcrum-timer-btn-stop');
				updateDisplays(); // Update displays immediately
				this.renderEntryCards(cardsContainer, pageData.entries, filePath, labelDisplay, labelInput);

				// Update activity panel
				this.refreshActivityPanel();
			}
		};

		addButton.onclick = async () => {
			const entryIndex = pageData.entries.length;
			const newEntry: TimeEntry = {
				id: `${filePath}-${entryIndex}-nostart`,
				label: 'New Entry',
				startTime: null,
				endTime: null,
				duration: 0,
				isPaused: false,
				tags: this.getDefaultTags()
			};
			pageData.entries.push(newEntry);
			await this.updateFrontmatter(filePath);
			this.renderEntryCards(cardsContainer, pageData.entries, filePath, labelDisplay, labelInput);
		};

		let lastEntrySignature = pageData.entries
			.map((e) => `${e.id}:${e.startTime ?? ""}:${e.endTime ?? ""}`)
			.join("|");

		const syncWidgetFromPageData = () => {
			const fresh = this.timeData.get(filePath);
			if (fresh) {
				pageData = fresh;
			}
			const entrySignature = pageData.entries
				.map((e) => `${e.id}:${e.startTime ?? ""}:${e.endTime ?? ""}`)
				.join("|");
			const currentActiveTimer = pageData.entries.find(
				(e) => e.startTime !== null && e.endTime === null,
			);

			if (currentActiveTimer) {
				if (labelInput) {
					labelInput.remove();
					labelInput = null;
					labelDisplay = topLine.createEl('div', {
						text: currentActiveTimer.label,
						cls: 'fulcrum-timer-label-display-running',
					});
					const playBtn = topLine.querySelector('.fulcrum-timer-btn-play-stop');
					if (playBtn) {
						topLine.insertBefore(labelDisplay, playBtn);
					}
				} else if (labelDisplay?.classList.contains('fulcrum-timer-label-display-running')) {
					labelDisplay.setText(currentActiveTimer.label);
				}
				setIcon(playStopBtn, 'square');
				playStopBtn.classList.remove('fulcrum-timer-btn-play');
				playStopBtn.classList.add('fulcrum-timer-btn-stop');
				if (!updateInterval) {
					updateInterval = window.setInterval(updateDisplays, 1000);
				}
			} else {
				if (labelDisplay?.classList.contains('fulcrum-timer-label-display-running')) {
					labelDisplay.remove();
					labelInput = topLine.createEl('input', {
						type: 'text',
						placeholder: 'Timer label...',
						cls: 'fulcrum-timer-label-input',
					}) as HTMLInputElement;
					const playBtn = topLine.querySelector('.fulcrum-timer-btn-play-stop');
					if (playBtn) {
						topLine.insertBefore(labelInput, playBtn);
					}
					labelDisplay = labelInput;
				}
				setIcon(playStopBtn, 'play');
				playStopBtn.classList.remove('fulcrum-timer-btn-stop');
				playStopBtn.classList.add('fulcrum-timer-btn-play');
				if (updateInterval) {
					clearInterval(updateInterval);
					updateInterval = null;
				}
			}

			updateDisplays();
			if (entrySignature !== lastEntrySignature) {
				lastEntrySignature = entrySignature;
				this.renderEntryCards(cardsContainer, pageData.entries, filePath, labelDisplay, labelInput);
			}
		};

		const unregisterRefresh = this.registerTimerWidgetRefresh(filePath, syncWidgetFromPageData);
		return () => {
			unregisterRefresh();
			if (updateInterval != null) {
				window.clearInterval(updateInterval);
				updateInterval = null;
			}
		};
	}


	async processReportCodeBlock(source: string, el: HTMLElement, ctx: MarkdownPostProcessorContext) {
		// Create container immediately
		const container = el.createDiv({ cls: 'fulcrum-timer-report-container' });
		
		// Show loading indicator
		const loadingContainer = container.createDiv({ cls: 'fulcrum-timer-report-loading' });
		const loadingText = loadingContainer.createDiv({ cls: 'fulcrum-timer-report-loading-text' });
		loadingText.setText('Loading Lapse Report');
		
		const spinnerContainer = loadingContainer.createDiv({ cls: 'fulcrum-timer-report-loading-spinner' });
		const spinner = spinnerContainer.createEl('span', { cls: 'fulcrum-timer-spinner-icon' });
		setIcon(spinner, 'loader-2');
		
		// Parse the query
		const query = this.parseQuery(source);
		
		console.log('Lapse Report Query:', query);
		
		// Calculate date range
		const { startTime, endTime } = this.getDateRange(query);
		
		console.log('Date Range:', { 
			startTime: new Date(startTime).toISOString(), 
			endTime: new Date(endTime).toISOString() 
		});
		
		// Get all matching entries
		const matchedEntries = await this.getMatchingEntries(query, startTime, endTime);
		
		console.log('Matched Entries:', matchedEntries.length);
		
		// Group the entries
		const groupedData = this.groupEntries(matchedEntries, query.groupBy || 'project');
		
		console.log('Grouped Data:', groupedData.size, 'groups');
		
		// Clear loading indicator and render actual content
		container.empty();
		
		if (query.display === 'summary') {
			await this.renderReportSummary(container, groupedData, query);
		} else if (query.display === 'chart') {
			// Only show chart and legend, no table or summary
			await this.renderReportChartOnly(container, groupedData, query);
		} else {
			// Default to table
			await this.renderReportTable(container, groupedData, query);
		}
	}

	parseQuery(source: string): TimerQuery {
		const query: TimerQuery = {
			display: 'table',
			groupBy: 'project',
			chart: 'none'
		};
		
		const lines = source.split('\n').map(l => l.trim()).filter(l => l && !l.startsWith('#'));
		
		for (const line of lines) {
			const [key, ...valueParts] = line.split(':').map(s => s.trim());
			let value = valueParts.join(':').trim();
			
			if (!value) continue;
			
			// Clean up value: remove quotes, wiki-link brackets, etc.
			value = this.cleanQueryValue(value);
			
			switch (key.toLowerCase()) {
				case 'project':
					query.project = value;
					break;
				case 'tag':
					query.tag = value;
					break;
				case 'note':
					query.note = value;
					break;
				case 'from':
					query.from = value;
					break;
				case 'to':
					query.to = value;
					break;
				case 'period':
					const periodValue = value.toLowerCase();
					if (['today', 'thisweek', 'thismonth', 'lastweek', 'lastmonth'].includes(periodValue)) {
						// Normalize case variations
						if (periodValue === 'thisweek') query.period = 'thisWeek';
						else if (periodValue === 'thismonth') query.period = 'thisMonth';
						else if (periodValue === 'lastweek') query.period = 'lastWeek';
						else if (periodValue === 'lastmonth') query.period = 'lastMonth';
						else query.period = periodValue as 'today' | 'thisWeek' | 'thisMonth' | 'lastWeek' | 'lastMonth';
					}
					break;
				case 'group-by':
					if (['project', 'date', 'tag', 'note'].includes(value.toLowerCase())) {
						query.groupBy = value.toLowerCase() as 'project' | 'date' | 'tag' | 'note';
					}
					break;
				case 'display':
					if (['table', 'summary', 'chart'].includes(value.toLowerCase())) {
						query.display = value.toLowerCase() as 'table' | 'summary' | 'chart';
					}
					break;
				case 'chart':
					if (['bar', 'pie', 'none'].includes(value.toLowerCase())) {
						query.chart = value.toLowerCase() as 'bar' | 'pie' | 'none';
					}
					break;
			}
		}
		
		return query;
	}

	cleanQueryValue(value: string): string {
		// Remove wiki-link brackets [[ ]]
		value = value.replace(/\[\[/g, '').replace(/\]\]/g, '');
		// Remove quotes (single or double)
		value = value.replace(/^["']|["']$/g, '');
		// Remove # from tags
		value = value.replace(/^#/, '');
		return value.trim();
	}

	getDateRange(query: TimerQuery): { startTime: number; endTime: number } {
		let startTime: number;
		let endTime: number;
		
		// If period is specified, use it instead of from/to
		if (query.period) {
			const now = new Date();
			let startDate: Date;
			let endDate: Date = new Date(now);
			
			if (query.period === 'today') {
				startDate = new Date(now);
				startDate.setHours(0, 0, 0, 0);
			} else if (query.period === 'thisWeek') {
				startDate = new Date(now);
				const dayOfWeek = startDate.getDay();
				const daysFromFirstDay = (dayOfWeek - this.settings.firstDayOfWeek + 7) % 7;
				startDate.setDate(startDate.getDate() - daysFromFirstDay);
				startDate.setHours(0, 0, 0, 0);
			} else if (query.period === 'thisMonth') {
				startDate = new Date(now.getFullYear(), now.getMonth(), 1);
				startDate.setHours(0, 0, 0, 0);
			} else if (query.period === 'lastWeek') {
				const firstDayOfWeek = this.settings.firstDayOfWeek;
				const today = new Date(now);
				const dayOfWeek = today.getDay();
				const daysFromFirstDay = (dayOfWeek - firstDayOfWeek + 7) % 7;
				// Go to start of this week, then back 7 days
				startDate = new Date(today);
				startDate.setDate(today.getDate() - daysFromFirstDay - 7);
				startDate.setHours(0, 0, 0, 0);
				// End date is 6 days later (end of last week)
				endDate = new Date(startDate);
				endDate.setDate(startDate.getDate() + 6);
				endDate.setHours(23, 59, 59, 999);
			} else { // lastMonth
				const lastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
				startDate = new Date(lastMonth);
				startDate.setHours(0, 0, 0, 0);
				// Last day of last month
				endDate = new Date(now.getFullYear(), now.getMonth(), 0);
				endDate.setHours(23, 59, 59, 999);
			}
			
			startTime = startDate.getTime();
			endTime = endDate.getTime();
		} else {
			// Use from/to if specified
			if (query.from) {
				const startDate = new Date(query.from);
				startDate.setHours(0, 0, 0, 0);
				startTime = startDate.getTime();
			} else {
				// Default to today
				const today = new Date();
				today.setHours(0, 0, 0, 0);
				startTime = today.getTime();
			}
			
			if (query.to) {
				const endDate = new Date(query.to);
				endDate.setHours(23, 59, 59, 999);
				endTime = endDate.getTime();
			} else {
				// Default to end of today
				const today = new Date();
				today.setHours(23, 59, 59, 999);
				endTime = today.getTime();
			}
		}
		
		return { startTime, endTime };
	}

	/**
	 * Get the default note name (without timestamp) for a given file path
	 */
	getDefaultNoteName(filePath: string): string {
		const file = this.app.vault.getAbstractFileByPath(filePath);
		if (file && file instanceof TFile) {
			return this.removeTimestampFromFileName(file.basename);
		}
		const fileName = filePath.split('/').pop()?.replace('.md', '') || filePath;
		return this.removeTimestampFromFileName(fileName);
	}

	/**
	 * Get date range for a time period
	 */
	getDateRangeForPeriod(period: 'today' | 'thisWeek' | 'thisMonth' | 'lastWeek' | 'lastMonth'): { startTime: number; endTime: number } {
		const now = new Date();
		let startDate: Date;
		let endDate: Date = new Date(now);
		endDate.setHours(23, 59, 59, 999);

		if (period === 'today') {
			startDate = new Date(now);
			startDate.setHours(0, 0, 0, 0);
		} else if (period === 'thisWeek') {
			startDate = new Date(now);
			const dayOfWeek = startDate.getDay();
			const daysFromFirstDay = (dayOfWeek - this.settings.firstDayOfWeek + 7) % 7;
			startDate.setDate(startDate.getDate() - daysFromFirstDay);
			startDate.setHours(0, 0, 0, 0);
		} else if (period === 'thisMonth') {
			startDate = new Date(now.getFullYear(), now.getMonth(), 1);
			startDate.setHours(0, 0, 0, 0);
		} else if (period === 'lastWeek') {
			const firstDayOfWeek = this.settings.firstDayOfWeek;
			const today = new Date(now);
			const dayOfWeek = today.getDay();
			const daysFromFirstDay = (dayOfWeek - firstDayOfWeek + 7) % 7;
			startDate = new Date(today);
			startDate.setDate(today.getDate() - daysFromFirstDay - 7);
			startDate.setHours(0, 0, 0, 0);
			endDate = new Date(startDate);
			endDate.setDate(startDate.getDate() + 6);
			endDate.setHours(23, 59, 59, 999);
		} else { // lastMonth
			const lastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
			startDate = new Date(lastMonth);
			startDate.setHours(0, 0, 0, 0);
			endDate = new Date(now.getFullYear(), now.getMonth(), 0);
			endDate.setHours(23, 59, 59, 999);
		}

		return { startTime: startDate.getTime(), endTime: endDate.getTime() };
	}

	/** Portion of each entry's duration that falls inside [periodStart, periodEnd] (ms). */
	private sumEntryDurationsInPeriod(entries: TimeEntry[], periodStart: number, periodEnd: number): number {
		let totalDuration = 0;
		for (const entry of entries) {
			if (!entry.startTime) continue;
			const entryStart = entry.startTime;
			const entryEnd = entry.endTime || Date.now();
			if (entryStart > periodEnd || entryEnd < periodStart) continue;
			const windowStart = Math.max(entryStart, periodStart);
			const windowEnd = Math.min(entryEnd, periodEnd);
			if (entry.endTime) {
				const entryTotalDuration = entryEnd - entryStart;
				if (entryTotalDuration > 0) {
					const periodDuration = windowEnd - windowStart;
					totalDuration += entry.duration * (periodDuration / entryTotalDuration);
				}
			} else {
				totalDuration += windowEnd - windowStart;
			}
		}
		return totalDuration;
	}

	/**
	 * One vault pass for all Quick Start card durations (same period as note buttons).
	 * Avoids O(timers × files) cost from calling getTemplateButtonDuration per card.
	 */
	async computeQuickStartDurationMaps(): Promise<QuickStartDurationMaps> {
		const { startTime, endTime } = this.getDateRangeForPeriod(this.settings.noteButtonTimePeriod);
		const byProject = new Map<string, number>();
		const byNoteBase = new Map<string, number>();
		for (const file of this.app.vault.getMarkdownFiles()) {
			const path = file.path;
			if (this.isFileExcluded(path)) continue;
			const { entries, project } = await this.getCachedOrLoadEntries(path);
			if (entries.length === 0) continue;
			const fileTotal = this.sumEntryDurationsInPeriod(entries, startTime, endTime);
			if (fileTotal <= 0) continue;
			if (project) {
				byProject.set(project, (byProject.get(project) ?? 0) + fileTotal);
			}
			const baseName = this.getDefaultNoteName(path);
			byNoteBase.set(baseName, (byNoteBase.get(baseName) ?? 0) + fileTotal);
		}
		return { byProject, byNoteBase };
	}

	/**
	 * Calculate duration for a template button based on settings
	 * Always aggregates across multiple notes based on the duration type
	 */
	async getTemplateButtonDuration(
		templateName: string,
		templateProject: string | null,
		opts?: { bypassShowSetting?: boolean; mode?: 'project' | 'note' }
	): Promise<number> {
		if (!opts?.bypassShowSetting && !this.settings.showDurationOnNoteButtons) {
			return 0;
		}

		const { startTime, endTime } = this.getDateRangeForPeriod(this.settings.noteButtonTimePeriod);
		const markdownFiles = this.app.vault.getMarkdownFiles();
		const durationType = opts?.mode ?? this.settings.noteButtonDurationType;

		if (durationType === 'project') {
			if (!templateProject) return 0;
			let totalDuration = 0;
			for (const file of markdownFiles) {
				const currentFilePath = file.path;
				if (this.isFileExcluded(currentFilePath)) continue;
				const { entries, project } = await this.getCachedOrLoadEntries(currentFilePath);
				if (project !== templateProject || entries.length === 0) continue;
				totalDuration += this.sumEntryDurationsInPeriod(entries, startTime, endTime);
			}
			return totalDuration;
		}

		let totalDuration = 0;
		for (const file of markdownFiles) {
			const currentFilePath = file.path;
			if (this.isFileExcluded(currentFilePath)) continue;
			if (this.getDefaultNoteName(currentFilePath) !== templateName) continue;
			const { entries } = await this.getCachedOrLoadEntries(currentFilePath);
			totalDuration += this.sumEntryDurationsInPeriod(entries, startTime, endTime);
		}
		return totalDuration;
	}

	/**
	 * Calculate duration for a note based on settings
	 * Always aggregates across multiple notes based on the duration type
	 */
	async getNoteButtonDuration(filePath: string): Promise<number> {
		if (!this.settings.showDurationOnNoteButtons) {
			return 0;
		}

		// Get the time period for the calculation
		const { startTime, endTime } = this.getDateRangeForPeriod(this.settings.noteButtonTimePeriod);
		
		let totalDuration = 0;
		const markdownFiles = this.app.vault.getMarkdownFiles();
		
		if (this.settings.noteButtonDurationType === 'project') {
			// Aggregate by project: include all notes with the same project (that have lapse frontmatter)
			const project = await this.getProjectFromFrontmatter(filePath);
			if (!project) {
				return 0; // No project, so no aggregate to show
			}
			
			for (const file of markdownFiles) {
				const currentFilePath = file.path;
				
				// Skip excluded folders
				if (this.isFileExcluded(currentFilePath)) {
					continue;
				}
				
				// Get project for this file
				const currentProject = await this.getProjectFromFrontmatter(currentFilePath);
				
				// Only include notes with the same project (and that have lapse frontmatter)
				if (currentProject === project) {
					const { entries } = await this.getCachedOrLoadEntries(currentFilePath);
					// Only count if the file has lapse entries (has frontmatter with lapse data)
					if (entries.length > 0) {
						for (const entry of entries) {
							if (entry.startTime) {
								// Count entries that overlap with the time period
								const entryStart = entry.startTime;
								const entryEnd = entry.endTime || Date.now();
								
								// Entry overlaps if it starts before period ends and ends after period starts
								if (entryStart <= endTime && entryEnd >= startTime) {
									// Calculate the portion of duration within the period
									const periodStart = Math.max(entryStart, startTime);
									const periodEnd = Math.min(entryEnd, endTime);
									
									if (entry.endTime) {
										// Completed entry: use stored duration, but only count the portion within period
										// entry.duration is the actual tracked duration (may include pauses)
										const entryTotalDuration = entryEnd - entryStart;
										if (entryTotalDuration > 0) {
											// Calculate what portion of the entry's time span is within the period
											const periodDuration = periodEnd - periodStart;
											// Scale the stored duration proportionally
											const scaledDuration = entry.duration * (periodDuration / entryTotalDuration);
											totalDuration += scaledDuration;
										}
									} else {
										// Active entry: use actual time within period
										totalDuration += (periodEnd - periodStart);
									}
								}
							}
						}
					}
				}
			}
		} else {
			// Aggregate by note: include all notes that share the same base filename (without timestamp)
			const baseNoteName = this.getDefaultNoteName(filePath);
			
			for (const file of markdownFiles) {
				const currentFilePath = file.path;
				
				// Skip excluded folders
				if (this.isFileExcluded(currentFilePath)) {
					continue;
				}
				
				// Get base name (without timestamp) for this file
				const currentBaseName = this.getDefaultNoteName(currentFilePath);
				
				// Include all notes with the same base name (ignoring timestamp)
				if (currentBaseName === baseNoteName) {
					const { entries } = await this.getCachedOrLoadEntries(currentFilePath);
					for (const entry of entries) {
						if (entry.startTime) {
							// Count entries that overlap with the time period
							const entryStart = entry.startTime;
							const entryEnd = entry.endTime || Date.now();
							
							// Entry overlaps if it starts before period ends and ends after period starts
							if (entryStart <= endTime && entryEnd >= startTime) {
								// Calculate the portion of duration within the period
								const periodStart = Math.max(entryStart, startTime);
								const periodEnd = Math.min(entryEnd, endTime);
								
								if (entry.endTime) {
									// Completed entry: use stored duration, but only count the portion within period
									// entry.duration is the actual tracked duration (may include pauses)
									const entryTotalDuration = entryEnd - entryStart;
									if (entryTotalDuration > 0) {
										// Calculate what portion of the entry's time span is within the period
										const periodDuration = periodEnd - periodStart;
										// Scale the stored duration proportionally
										const scaledDuration = entry.duration * (periodDuration / entryTotalDuration);
										totalDuration += scaledDuration;
									}
								} else {
									// Active entry: use actual time within period
									totalDuration += (periodEnd - periodStart);
								}
							}
						}
					}
				}
			}
		}
		
		return totalDuration;
	}

	async getMatchingEntries(query: TimerQuery, startTime: number, endTime: number): Promise<Array<{
		filePath: string;
		entry: TimeEntry;
		project: string | null;
		noteName: string;
		noteTags: string[];
	}>> {
		const matchedEntries: Array<{
			filePath: string;
			entry: TimeEntry;
			project: string | null;
			noteName: string;
			noteTags: string[];
		}> = [];
		
		const markdownFiles = this.app.vault.getMarkdownFiles();
		
		for (const file of markdownFiles) {
			const filePath = file.path;
			
			// Skip excluded folders
			if (this.isFileExcluded(filePath)) {
				continue;
			}
			
			// Get note name
			let noteName = file.basename;
			if (this.settings.hideTimestampsInViews) {
				noteName = this.removeTimestampFromFileName(noteName);
			}
			
			// Filter by note name if specified
			if (query.note && !noteName.toLowerCase().includes(query.note.toLowerCase())) {
				continue;
			}
			
			// Get entries and project from cache
			const { entries: fileEntries, project } = await this.getCachedOrLoadEntries(filePath);
			
			// Filter by project if specified
			if (query.project) {
				if (!project) {
					continue; // Skip files with no project if project filter is specified
				}
				if (!project.toLowerCase().includes(query.project.toLowerCase())) {
					continue;
				}
			}
			
			// Get note tags from frontmatter
			const noteTags = await this.getNoteTags(filePath);
			
			// Process entries
			for (const entry of fileEntries) {
				// Filter by date range
				if (!entry.startTime || entry.startTime < startTime || entry.startTime > endTime) {
					continue;
				}
				
				// Filter by tag if specified (check both note tags and entry tags)
				if (query.tag) {
					const tagLower = query.tag.toLowerCase();
					const hasNoteTag = noteTags.some(t => t.toLowerCase().includes(tagLower));
					const hasEntryTag = entry.tags && entry.tags.some(t => t.toLowerCase().includes(tagLower));
					
					if (!hasNoteTag && !hasEntryTag) {
						continue;
					}
				}
				
				// Include completed entries and active timers
				if (entry.endTime || (entry.startTime && !entry.endTime)) {
					matchedEntries.push({
						filePath,
						entry,
						project,
						noteName,
						noteTags
					});
				}
			}
		}
		
		return matchedEntries;
	}

	async getNoteTags(filePath: string): Promise<string[]> {
		const file = this.app.vault.getAbstractFileByPath(filePath);
		if (!file || !(file instanceof TFile)) {
			return [];
		}
		
		try {
			const content = await this.app.vault.read(file);
			const frontmatterRegex = /^---\n([\s\S]*?)\n---/;
			const match = content.match(frontmatterRegex);
			
			if (!match) {
				return [];
			}
			
			const frontmatter = match[1];
			const tagsMatch = frontmatter.match(/tags?:\s*\[?([^\]]+)\]?/);
			
			if (tagsMatch) {
				return tagsMatch[1]
					.split(',')
					.map(t => t.trim().replace(/['"#]/g, ''))
					.filter(t => t);
			}
			
			return [];
		} catch (error) {
			return [];
		}
	}

	groupEntries(entries: Array<{
		filePath: string;
		entry: TimeEntry;
		project: string | null;
		noteName: string;
		noteTags: string[];
	}>, groupBy: 'project' | 'date' | 'tag' | 'note'): Map<string, {
		totalTime: number;
		entryCount: number;
		entries: Array<{
			filePath: string;
			entry: TimeEntry;
			project: string | null;
			noteName: string;
			noteTags: string[];
		}>;
	}> {
		const grouped = new Map<string, {
			totalTime: number;
			entryCount: number;
			entries: Array<{
				filePath: string;
				entry: TimeEntry;
				project: string | null;
				noteName: string;
				noteTags: string[];
			}>;
		}>();
		
		for (const item of entries) {
			let groupKey: string;
			
			if (groupBy === 'project') {
				groupKey = item.project ? item.project.split('/').pop() || 'No Project' : 'No Project';
			} else if (groupBy === 'date') {
				const date = new Date(item.entry.startTime!);
				groupKey = date.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
			} else if (groupBy === 'note') {
				groupKey = item.noteName || 'Unknown Note';
			} else { // tag
				groupKey = item.entry.tags && item.entry.tags.length > 0 ? `#${item.entry.tags[0]}` : 'No Tag';
			}
			
			if (!grouped.has(groupKey)) {
				grouped.set(groupKey, {
					totalTime: 0,
					entryCount: 0,
					entries: []
				});
			}
			
			const group = grouped.get(groupKey)!;
			const entryDuration = item.entry.endTime 
				? item.entry.duration 
				: item.entry.duration + (Date.now() - item.entry.startTime!);
			
			group.totalTime += entryDuration;
			group.entryCount++;
			group.entries.push(item);
		}
		
		return grouped;
	}

	async renderReportSummary(container: HTMLElement, groupedData: Map<string, any>, query: TimerQuery) {
		container.createEl('h4', { text: 'Summary', cls: 'fulcrum-timer-report-title' });
		
		// Calculate total time
		let totalTime = 0;
		groupedData.forEach(group => {
			totalTime += group.totalTime;
		});
		
		// Display total time
		const summaryDiv = container.createDiv({ cls: 'fulcrum-timer-report-summary-total' });
		summaryDiv.createEl('span', { text: 'Total Time: ', cls: 'fulcrum-timer-report-summary-label' });
		summaryDiv.createEl('span', { text: this.formatTimeAsHHMMSS(totalTime), cls: 'fulcrum-timer-report-summary-value' });
		
		// Show breakdown by group
		const breakdownDiv = container.createDiv({ cls: 'fulcrum-timer-report-breakdown' });
		
		// Sort groups by time descending
		const sortedGroups = Array.from(groupedData.entries()).sort((a, b) => b[1].totalTime - a[1].totalTime);
		
		const groupBy = query.groupBy || 'project';
		for (const [groupName, group] of sortedGroups) {
			const groupDiv = breakdownDiv.createDiv({ cls: 'fulcrum-timer-report-breakdown-item' });
			const nameSpan = groupDiv.createEl('span', { text: groupName, cls: 'fulcrum-timer-report-breakdown-name' });
			// Color the group name if grouping by project
			if (groupBy === 'project') {
				const projectColor = await this.getProjectColor(groupName);
				if (projectColor) {
					nameSpan.style.color = projectColor;
				}
			}
			groupDiv.createEl('span', { text: this.formatTimeAsHHMMSS(group.totalTime), cls: 'fulcrum-timer-report-breakdown-time' });
		}
		
		// Render chart if specified
		if (query.chart && query.chart !== 'none' && sortedGroups.length > 0) {
			const chartContainer = container.createDiv({ cls: 'fulcrum-timer-report-chart-container' });
			const chartData = sortedGroups.map(([group, data]) => ({
				group,
				totalTime: data.totalTime
			}));
			await this.renderReportChart(chartContainer, chartData, totalTime, query.chart, query.groupBy);
		}
	}

	async renderReportTable(container: HTMLElement, groupedData: Map<string, any>, query: TimerQuery) {
		container.createEl('h4', { text: 'Report', cls: 'fulcrum-timer-report-title' });
		
		// Calculate total time
		let totalTime = 0;
		groupedData.forEach(group => {
			totalTime += group.totalTime;
		});
		
		// Display total time
		const summaryDiv = container.createDiv({ cls: 'fulcrum-timer-report-summary-total' });
		summaryDiv.createEl('span', { text: 'Total: ', cls: 'fulcrum-timer-report-summary-label' });
		summaryDiv.createEl('span', { text: this.formatTimeAsHHMMSS(totalTime), cls: 'fulcrum-timer-report-summary-value' });
		
		// Create table
		const tableContainer = container.createDiv({ cls: 'fulcrum-timer-report-table-container' });
		const table = tableContainer.createEl('table', { cls: 'fulcrum-timer-reports-table' });
		
		const thead = table.createEl('thead');
		const headerRow = thead.createEl('tr');
		const groupBy = query.groupBy || 'project';
		
		// When grouping by note, show individual entries with more columns
		if (groupBy === 'note') {
			headerRow.createEl('th', { text: 'Note' });
			headerRow.createEl('th', { text: 'Label' });
			headerRow.createEl('th', { text: 'Time' });
		} else {
			headerRow.createEl('th', { text: this.getGroupByLabel(groupBy) });
			headerRow.createEl('th', { text: 'Entries' });
			headerRow.createEl('th', { text: 'Time' });
		}
		
		const tbody = table.createEl('tbody');
		
		// Sort groups by time descending
		const sortedGroups = Array.from(groupedData.entries()).sort((a, b) => b[1].totalTime - a[1].totalTime);
		
		if (groupBy === 'note') {
			// Show individual entries for each note
			for (const [groupName, group] of sortedGroups) {
				// Sort entries by start time (newest first)
				const sortedEntries = [...group.entries].sort((a, b) => (b.entry.startTime || 0) - (a.entry.startTime || 0));
				
				for (const entryItem of sortedEntries) {
					const row = tbody.createEl('tr');
					row.createEl('td', { text: groupName });
					row.createEl('td', { text: entryItem.entry.label });
					
					const entryDuration = entryItem.entry.endTime 
						? entryItem.entry.duration 
						: entryItem.entry.duration + (Date.now() - (entryItem.entry.startTime || 0));
					row.createEl('td', { text: this.formatTimeAsHHMMSS(entryDuration) });
				}
			}
		} else {
			// Show grouped summary
			for (const [groupName, group] of sortedGroups) {
				const row = tbody.createEl('tr');
				const groupCell = row.createEl('td');
				// Color the group name if grouping by project
				if (groupBy === 'project') {
					const projectColor = await this.getProjectColor(groupName);
					const groupSpan = groupCell.createSpan({ text: groupName });
					if (projectColor) {
						groupSpan.style.color = projectColor;
					}
				} else {
					groupCell.setText(groupName);
				}
				row.createEl('td', { text: group.entryCount.toString() });
				row.createEl('td', { text: this.formatTimeAsHHMMSS(group.totalTime) });
			}
		}
		
		// Render chart if specified
		if (query.chart && query.chart !== 'none' && sortedGroups.length > 0) {
			const chartContainer = container.createDiv({ cls: 'fulcrum-timer-report-chart-container' });
			const chartData = sortedGroups.map(([group, data]) => ({
				group,
				totalTime: data.totalTime
			}));
			await this.renderReportChart(chartContainer, chartData, totalTime, query.chart, query.groupBy);
		}
	}

	getGroupByLabel(groupBy: string): string {
		switch (groupBy) {
			case 'project': return 'Project';
			case 'date': return 'Date';
			case 'tag': return 'Tag';
			case 'note': return 'Note';
			default: return 'Group';
		}
	}

	async renderReportChartOnly(container: HTMLElement, groupedData: Map<string, any>, query: TimerQuery) {
		// Calculate total time
		let totalTime = 0;
		groupedData.forEach(group => {
			totalTime += group.totalTime;
		});
		
		// Sort groups by time descending
		const sortedGroups = Array.from(groupedData.entries()).sort((a, b) => b[1].totalTime - a[1].totalTime);
		
		// Only render chart if chart type is specified and not 'none'
		if (query.chart && query.chart !== 'none' && sortedGroups.length > 0) {
			const chartContainer = container.createDiv({ cls: 'fulcrum-timer-report-chart-container' });
			const chartData = sortedGroups.map(([group, data]) => ({
				group,
				totalTime: data.totalTime
			}));
			await this.renderReportChart(chartContainer, chartData, totalTime, query.chart, query.groupBy);
		} else {
			// If no chart specified or 'none', show a message
			container.createEl('p', { 
				text: 'Please specify a chart type (chart: pie or chart: bar)', 
				cls: 'fulcrum-timer-report-error' 
			});
		}
	}

	async renderReportChart(container: HTMLElement, data: Array<{ group: string; totalTime: number }>, totalTime: number, chartType: 'bar' | 'pie', groupBy?: string) {
		if (chartType === 'pie') {
			await this.renderPieChart(container, data, totalTime, groupBy);
		} else {
			await this.renderBarChart(container, data, totalTime, groupBy);
		}
	}

	async renderPieChart(container: HTMLElement, data: Array<{ group: string; totalTime: number }>, totalTime: number, groupBy?: string) {
		const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		svg.setAttribute('class', 'fulcrum-timer-report-pie-chart');
		svg.setAttribute('width', '300');
		svg.setAttribute('height', '300');
		svg.setAttribute('viewBox', '0 0 300 300');
		container.appendChild(svg);

		const defaultColors = [
			'#4A90E2', '#50C878', '#FF6B6B', '#FFD93D', 
			'#9B59B6', '#E67E22', '#1ABC9C', '#E74C3C'
		];

		// Fetch project colors if grouping by project
		const isGroupingByProject = groupBy === 'project';
		const dataWithColors = await Promise.all(data.map(async ({ group, totalTime: time }, index) => {
			let color = defaultColors[index % defaultColors.length];
			if (isGroupingByProject) {
				const projectColor = await this.getProjectColor(group);
				if (projectColor) {
					color = projectColor;
				}
			}
			return { group, totalTime: time, color };
		}));

		const centerX = 150;
		const centerY = 150;
		const radius = 100;
		let currentAngle = -Math.PI / 2; // Start at top

		dataWithColors.forEach(({ group, totalTime: time, color }) => {
			const percentage = time / totalTime;
			const angle = percentage * 2 * Math.PI;

			const startAngle = currentAngle;
			const endAngle = currentAngle + angle;

			const x1 = centerX + radius * Math.cos(startAngle);
			const y1 = centerY + radius * Math.sin(startAngle);
			const x2 = centerX + radius * Math.cos(endAngle);
			const y2 = centerY + radius * Math.sin(endAngle);

			const largeArc = angle > Math.PI ? 1 : 0;

			const pathData = [
				`M ${centerX} ${centerY}`,
				`L ${x1} ${y1}`,
				`A ${radius} ${radius} 0 ${largeArc} 1 ${x2} ${y2}`,
				'Z'
			].join(' ');

			const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
			path.setAttribute('d', pathData);
			path.setAttribute('fill', color);
			path.setAttribute('stroke', 'var(--background-primary)');
			path.setAttribute('stroke-width', '2');
			svg.appendChild(path);

			currentAngle += angle;
		});

		// Add legend
		const legend = container.createDiv({ cls: 'fulcrum-timer-report-legend' });
		dataWithColors.forEach(({ group, totalTime: time, color }) => {
			const legendItem = legend.createDiv({ cls: 'fulcrum-timer-report-legend-item' });
			const colorBox = legendItem.createDiv({ cls: 'fulcrum-timer-report-legend-color' });
			colorBox.style.backgroundColor = color;
			const label = legendItem.createDiv({ cls: 'fulcrum-timer-report-legend-label' });
			const nameSpan = label.createSpan({ text: group });
			// Color the project name if grouping by project
			if (isGroupingByProject) {
				nameSpan.style.color = color;
			}
			label.createSpan({ text: this.formatTimeAsHHMMSS(time), cls: 'fulcrum-timer-report-legend-time' });
		});
	}

	async renderBarChart(container: HTMLElement, data: Array<{ group: string; totalTime: number }>, totalTime: number, groupBy?: string) {
		const viewBoxWidth = 800;
		const chartHeight = 250;
		const labelHeight = 80;
		const totalHeight = chartHeight + labelHeight;
		const padding = 40;
		const chartAreaWidth = viewBoxWidth - (padding * 2);
		
		const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		svg.setAttribute('class', 'fulcrum-timer-report-bar-chart');
		svg.setAttribute('width', '100%');
		svg.setAttribute('height', '300');
		svg.setAttribute('viewBox', `0 0 ${viewBoxWidth} ${totalHeight}`);
		svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
		container.appendChild(svg);

		const defaultColors = [
			'#4A90E2', '#50C878', '#FF6B6B', '#FFD93D', 
			'#9B59B6', '#E67E22', '#1ABC9C', '#E74C3C'
		];

		// Fetch project colors if grouping by project
		const isGroupingByProject = groupBy === 'project';
		const dataWithColors = await Promise.all(data.map(async (item, index) => {
			let color = defaultColors[index % defaultColors.length];
			if (isGroupingByProject) {
				const projectColor = await this.getProjectColor(item.group);
				if (projectColor) {
					color = projectColor;
				}
			}
			return { ...item, color };
		}));

		const maxTime = Math.max(...dataWithColors.map(d => d.totalTime));
		const barCount = dataWithColors.length;
		const barWidth = chartAreaWidth / barCount;
		const maxBarHeight = chartHeight - padding * 2;

		dataWithColors.forEach((item, index) => {
			const barHeight = maxTime > 0 ? (item.totalTime / maxTime) * maxBarHeight : 0;
			const x = padding + index * barWidth;
			const y = chartHeight - padding - barHeight;

			const barGap = barWidth * 0.1;
			const actualBarWidth = barWidth - barGap;
			
			const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
			rect.setAttribute('x', (x + barGap / 2).toString());
			rect.setAttribute('y', y.toString());
			rect.setAttribute('width', actualBarWidth.toString());
			rect.setAttribute('height', barHeight.toString());
			rect.setAttribute('fill', item.color);
			rect.setAttribute('rx', '4');
			svg.appendChild(rect);

			// Label
			const labelY = chartHeight + 10;
			const foreignObject = document.createElementNS('http://www.w3.org/2000/svg', 'foreignObject');
			foreignObject.setAttribute('x', (x + barGap / 2).toString());
			foreignObject.setAttribute('y', labelY.toString());
			foreignObject.setAttribute('width', actualBarWidth.toString());
			foreignObject.setAttribute('height', labelHeight.toString());
			
			const labelDiv = document.createElement('div');
			labelDiv.setAttribute('class', 'fulcrum-timer-chart-label');
			labelDiv.style.width = '100%';
			labelDiv.style.height = '100%';
			labelDiv.style.display = 'flex';
			labelDiv.style.alignItems = 'flex-start';
			labelDiv.style.justifyContent = 'center';
			labelDiv.style.fontSize = barCount > 15 ? '9px' : barCount > 10 ? '10px' : '11px';
			// Color the label with project color if grouping by project
			labelDiv.style.color = isGroupingByProject ? item.color : 'var(--text-muted)';
			labelDiv.style.textAlign = 'center';
			labelDiv.style.wordWrap = 'break-word';
			labelDiv.style.overflowWrap = 'break-word';
			labelDiv.style.lineHeight = '1.2';
			labelDiv.style.padding = '0 2px';
			
			if (barCount > 10) {
				labelDiv.style.writingMode = 'vertical-rl';
				labelDiv.style.textOrientation = 'mixed';
				labelDiv.style.transform = 'rotate(180deg)';
				labelDiv.style.alignItems = 'center';
			}
			
			labelDiv.textContent = item.group;
			foreignObject.appendChild(labelDiv);
			svg.appendChild(foreignObject);
		});
	}

	renderEntryCards(cardsContainer: HTMLElement, entries: TimeEntry[], filePath: string, labelDisplay?: HTMLElement, labelInput?: HTMLInputElement | null) {
		cardsContainer.empty();

		entries.forEach((entry, index) => {
			const card = cardsContainer.createDiv({ cls: 'fulcrum-timer-entry-card' });
			
			// Top line: label and action buttons
			const topLine = card.createDiv({ cls: 'fulcrum-timer-card-top-line' });
			const labelDiv = topLine.createDiv({ cls: 'fulcrum-timer-card-label' });
			labelDiv.setText(entry.label);
			
			// Action buttons
			const actionsDiv = topLine.createDiv({ cls: 'fulcrum-timer-card-actions' });
			const editBtn = actionsDiv.createEl('button', { cls: 'fulcrum-timer-card-btn-edit' });
			const deleteBtn = actionsDiv.createEl('button', { cls: 'fulcrum-timer-card-btn-delete' });
			
			setIcon(editBtn, 'pencil');
			setIcon(deleteBtn, 'trash');

			// Second line: start, end, duration
			const detailsLine = card.createDiv({ cls: 'fulcrum-timer-card-details' });
			
			const startText = entry.startTime 
				? new Date(entry.startTime).toLocaleString('en-US', { 
					month: 'short', day: 'numeric', year: 'numeric',
					hour: 'numeric', minute: '2-digit'
				})
				: '--';
			const endText = entry.endTime 
				? new Date(entry.endTime).toLocaleString('en-US', { 
					month: 'short', day: 'numeric', year: 'numeric',
					hour: 'numeric', minute: '2-digit'
				})
				: '--';
			detailsLine.createSpan({ text: `Start: ${startText}`, cls: 'fulcrum-timer-card-detail' });
			detailsLine.createSpan({ text: `End: ${endText}`, cls: 'fulcrum-timer-card-detail' });

			// Third line: duration and tags on same line
			const bottomLine = card.createDiv({ cls: 'fulcrum-timer-card-bottom-line' });
			const durationText = this.formatTimeAsHHMMSS(entry.duration);
			bottomLine.createSpan({ text: `Duration: ${durationText}`, cls: 'fulcrum-timer-card-detail' });

			// Tags on the same line
			if (entry.tags && entry.tags.length > 0) {
				const tagsContainer = bottomLine.createDiv({ cls: 'fulcrum-timer-card-tags-inline' });
				entry.tags.forEach(tag => {
					const tagEl = tagsContainer.createSpan({ text: `#${tag}`, cls: 'fulcrum-timer-card-tag' });
				});
			}

			// Edit button handler - opens modal
			const entryId = entry.id;
			editBtn.onclick = async (ev) => {
				ev.stopPropagation();
				await this.showEditModal(entryId, filePath, labelDisplay, labelInput, () => {
					// Refresh cards after edit
					const pageData = this.timeData.get(filePath);
					if (pageData) {
						this.renderEntryCards(cardsContainer, pageData.entries, filePath, labelDisplay, labelInput);
					}
				});
			};

			// Delete button handler - shows confirmation
			deleteBtn.onclick = async (ev) => {
				ev.stopPropagation();
				const confirmed = await this.showDeleteConfirmation(entry.label);
				if (confirmed) {
					const pageData = this.timeData.get(filePath);
					const entryIndex = pageData?.entries.findIndex((e) => e.id === entryId) ?? -1;
					if (pageData && entryIndex >= 0 && entryIndex < pageData.entries.length) {
						// Remove entry by index for stability
						pageData.entries.splice(entryIndex, 1);
						pageData.totalTimeTracked = pageData.entries.reduce((sum, e) => sum + e.duration, 0);
						await this.updateFrontmatter(filePath);
						// Invalidate cache so other views see the change
						this.invalidateCacheForFile(filePath);
						this.renderEntryCards(cardsContainer, pageData.entries, filePath, labelDisplay, labelInput);
					}
				}
			};
		});
	}

	async showEditModal(
		entryRef: number | string,
		filePath: string,
		labelDisplay?: HTMLElement,
		labelInputParam?: HTMLInputElement | null,
		onSave?: () => void,
	) {
		// Get the entry from pageData using id or index
		const pageData = this.timeData.get(filePath);
		if (!pageData) {
			console.error('No pageData for edit modal', filePath);
			return;
		}
		const entryIndex =
			typeof entryRef === 'string'
				? pageData.entries.findIndex((e) => e.id === entryRef)
				: entryRef;
		if (entryIndex < 0 || entryIndex >= pageData.entries.length) {
			console.error('Invalid entry reference or no pageData', entryRef, filePath);
			return;
		}
		const entry = pageData.entries[entryIndex];
		
		const modal = new Modal(this.app);
		modal.titleEl.setText('Edit Entry');
		
		const content = modal.contentEl;
		content.empty();

		// Label input
		const labelContainer = content.createDiv({ cls: 'fulcrum-timer-modal-field' });
		labelContainer.createEl('label', { text: 'Label', attr: { for: 'fulcrum-timer-edit-label' } });
		const labelInput = labelContainer.createEl('input', {
				type: 'text',
				value: entry.label,
			cls: 'fulcrum-timer-modal-input',
			attr: { id: 'fulcrum-timer-edit-label' }
		}) as HTMLInputElement;

		// Start input
		const startContainer = content.createDiv({ cls: 'fulcrum-timer-modal-field' });
		startContainer.createEl('label', { text: 'Start Time', attr: { for: 'fulcrum-timer-edit-start' } });
		const startInput = startContainer.createEl('input', {
				type: 'datetime-local',
			cls: 'fulcrum-timer-modal-input',
			attr: { id: 'fulcrum-timer-edit-start' }
		}) as HTMLInputElement;
			if (entry.startTime) {
			startInput.value = this.formatDateTimeLocal(new Date(entry.startTime));
		}

		// End input
		const endContainer = content.createDiv({ cls: 'fulcrum-timer-modal-field' });
		endContainer.createEl('label', { text: 'End Time', attr: { for: 'fulcrum-timer-edit-end' } });
		const endInput = endContainer.createEl('input', {
				type: 'datetime-local',
			cls: 'fulcrum-timer-modal-input',
			attr: { id: 'fulcrum-timer-edit-end' }
		}) as HTMLInputElement;
			if (entry.endTime) {
			endInput.value = this.formatDateTimeLocal(new Date(entry.endTime));
		}

		// Duration display (read-only)
		const durationContainer = content.createDiv({ cls: 'fulcrum-timer-modal-field' });
		durationContainer.createEl('label', { text: 'Duration', attr: { for: 'fulcrum-timer-edit-duration' } });
		const durationInput = durationContainer.createEl('input', {
				type: 'text',
				value: this.formatTimeAsHHMMSS(entry.duration),
			cls: 'fulcrum-timer-modal-input',
			attr: { id: 'fulcrum-timer-edit-duration', readonly: 'true' }
		}) as HTMLInputElement;
			durationInput.readOnly = true;

		// Tags input
		const tagsContainer = content.createDiv({ cls: 'fulcrum-timer-modal-field' });
		tagsContainer.createEl('label', { text: 'Tags (comma-separated, without #)', attr: { for: 'fulcrum-timer-edit-tags' } });
		const tagsInput = tagsContainer.createEl('input', {
			type: 'text',
			value: (entry.tags || []).join(', '),
			cls: 'fulcrum-timer-modal-input',
			attr: { id: 'fulcrum-timer-edit-tags', placeholder: 'tag1, tag2, tag3' }
		}) as HTMLInputElement;

		// Buttons
		const buttonContainer = content.createDiv({ cls: 'fulcrum-timer-modal-buttons' });
		const saveBtn = buttonContainer.createEl('button', { text: 'Save', cls: 'mod-cta' });
		const cancelBtn = buttonContainer.createEl('button', { text: 'Cancel' });

		// Update duration when start/end change
		const updateDuration = () => {
			const start = this.parseDatetimeLocal(startInput.value);
			const end = this.parseDatetimeLocal(endInput.value);
			if (start && end) {
				const duration = Math.max(0, end - start);
				durationInput.value = this.formatTimeAsHHMMSS(duration);
			} else if (entry.startTime && !entry.endTime) {
				// Active timer - keep existing duration
				durationInput.value = this.formatTimeAsHHMMSS(entry.duration);
			} else {
				durationInput.value = this.formatTimeAsHHMMSS(entry.duration);
			}
		};

		startInput.addEventListener('change', updateDuration);
		endInput.addEventListener('change', updateDuration);

		// Save handler
		saveBtn.onclick = async () => {
			// Get fresh reference to pageData and entry by index
			const currentPageData = this.timeData.get(filePath);
			if (!currentPageData || entryIndex < 0 || entryIndex >= currentPageData.entries.length) {
				console.error('Invalid entry index or no pageData on save', entryIndex, filePath);
				modal.close();
				return;
			}
			
			const entryInData = currentPageData.entries[entryIndex];
			
			// Update the entry in pageData
			entryInData.label = labelInput.value;
			
			// Use parseDatetimeLocal to correctly handle local timezone
			entryInData.startTime = this.parseDatetimeLocal(startInput.value);
			entryInData.endTime = this.parseDatetimeLocal(endInput.value);
			
			// Update the entry ID to match new start time (for consistency)
			entryInData.id = `${filePath}-${entryIndex}-${entryInData.startTime || 'nostart'}`;

			// Parse tags (remove # if present, split by comma)
			const tagsStr = tagsInput.value.trim();
			if (tagsStr) {
				entryInData.tags = tagsStr.split(',').map(t => {
					t = t.trim();
					// Remove # if present
					return t.startsWith('#') ? t.substring(1) : t;
				}).filter(t => t);
			} else {
				entryInData.tags = [];
			}

			// Calculate duration from start and end times
			if (entryInData.startTime && entryInData.endTime) {
				entryInData.duration = Math.max(0, entryInData.endTime - entryInData.startTime);
			} else if (entryInData.startTime && !entryInData.endTime) {
				// Active timer - preserve existing duration
				// Don't recalculate
			}

			// Update action bar label if this is the active timer
			const isActiveTimer = entryInData.startTime !== null && entryInData.endTime === null;
			if (isActiveTimer && labelDisplay) {
				if (labelInputParam) {
					labelInputParam.value = entryInData.label;
				} else {
					labelDisplay.setText(entryInData.label);
				}
			}

			// Update in-memory totalTimeTracked
			currentPageData.totalTimeTracked = currentPageData.entries.reduce((sum, e) => sum + e.duration, 0);

			// Update frontmatter
			await this.updateFrontmatter(filePath);
			
			// Invalidate cache so reports see fresh data
			this.invalidateCacheForFile(filePath);
					
			modal.close();
			if (onSave) {
				onSave();
			}
		};

		cancelBtn.onclick = () => {
			modal.close();
		};

		modal.open();
	}

	async showDeleteConfirmation(entryLabel: string): Promise<boolean> {
		return new Promise((resolve) => {
			const modal = new Modal(this.app);
			modal.titleEl.setText('Delete Entry');
			
			const content = modal.contentEl;
			content.empty();
			content.createEl('p', { text: `Are you sure you want to delete "${entryLabel}"?` });
			
			const buttonContainer = content.createDiv({ cls: 'fulcrum-timer-modal-buttons' });
			const deleteBtn = buttonContainer.createEl('button', { text: 'Delete', cls: 'mod-warning' });
			const cancelBtn = buttonContainer.createEl('button', { text: 'Cancel' });

			deleteBtn.onclick = () => {
				modal.close();
				resolve(true);
			};

			cancelBtn.onclick = () => {
				modal.close();
				resolve(false);
			};

			modal.open();
		});
	}

	formatDateTimeLocal(date: Date): string {
		const year = date.getFullYear();
		const month = String(date.getMonth() + 1).padStart(2, '0');
		const day = String(date.getDate()).padStart(2, '0');
		const hours = String(date.getHours()).padStart(2, '0');
		const minutes = String(date.getMinutes()).padStart(2, '0');
		return `${year}-${month}-${day}T${hours}:${minutes}`;
	}

	formatTimeAsHHMMSS(milliseconds: number): string {
		const totalSeconds = Math.floor(milliseconds / 1000);
		const hours = Math.floor(totalSeconds / 3600);
		const minutes = Math.floor((totalSeconds % 3600) / 60);
		const seconds = totalSeconds % 60;
		return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
	}

	/** Elapsed ms for a running entry (respects pause and start-time adjustments). */
	getActiveEntryElapsedMs(entry: TimeEntry): number {
		const start = parseTimerTimestampMs(entry.startTime);
		if (start == null) return entry.duration;
		return entry.duration + (entry.isPaused ? 0 : Date.now() - start);
	}

	formatTimeForButton(milliseconds: number): string {
		const totalSeconds = Math.floor(milliseconds / 1000);
		const hours = Math.floor(totalSeconds / 3600);
		const minutes = Math.floor((totalSeconds % 3600) / 60);
		const seconds = totalSeconds % 60;
		
		// Hide hours if 00, otherwise show HH:MM:SS
		if (hours > 0) {
			return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
		} else {
			return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
		}
	}

	formatTimeForTimerDisplay(milliseconds: number): string {
		const totalSeconds = Math.floor(milliseconds / 1000);
		const hours = Math.floor(totalSeconds / 3600);
		const minutes = Math.floor((totalSeconds % 3600) / 60);
		const seconds = totalSeconds % 60;
		
		if (hours > 0) {
			// Show hours without leading zero: 1:00:00, 12:34:56
			return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
		} else {
			// No hours, just MM:SS
			return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
		}
	}

	formatTimestampForFrontmatter(timestamp: number | null | undefined): string | null {
		if (timestamp === null || timestamp === undefined) {
			return null;
		}
		return this.formatForDatetimeLocal(timestamp);
	}

	formatForDatetimeLocal(timestamp: number | null | undefined): string {
		if (timestamp === null || timestamp === undefined) {
			return '';
		}
		const date = new Date(timestamp);
		const pad = (value: number) => value.toString().padStart(2, '0');
		const year = date.getFullYear();
		const month = pad(date.getMonth() + 1);
		const day = pad(date.getDate());
		const hours = pad(date.getHours());
		const minutes = pad(date.getMinutes());
		const seconds = pad(date.getSeconds());
		return `${year}-${month}-${day}T${hours}:${minutes}:${seconds}`;
	}

	formatDateForFileName(date: Date): string {
		const year = date.getFullYear();
		const month = String(date.getMonth() + 1).padStart(2, '0');
		const day = String(date.getDate()).padStart(2, '0');
		const hours = String(date.getHours()).padStart(2, '0');
		const minutes = String(date.getMinutes()).padStart(2, '0');
		const seconds = String(date.getSeconds()).padStart(2, '0');
		
		return `${year}${month}${day}-${hours}${minutes}${seconds}`;
	}

	sanitizePathSegment(raw: string): string {
		const t = raw.replace(/[\/\\:*?"<>|#\n\r]/g, '-').replace(/-+/g, '-').trim();
		return t.length > 0 ? t : 'untitled';
	}

	/** Moment-style path tokens (YYYY, MM, DD, …) with or without {{ }}; plus {{project}}, {{title}}. */
	expandTimerPathTokens(pattern: string, date: Date, vars: { project?: string; title?: string }): string {
		const pad = (n: number, w = 2) => String(n).padStart(w, '0');
		const y = date.getFullYear();
		const M0 = date.getMonth();
		const d = date.getDate();
		const h = date.getHours();
		const mi = date.getMinutes();
		const s = date.getSeconds();
		const dayMs = date.getDay();
		const monthLong = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
		const monthShort = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
		const dayLong = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
		const dayShort = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

		let out = pattern
			.replace(/\{\{project\}\}/gi, this.sanitizePathSegment(vars.project ?? ''))
			.replace(/\{\{title\}\}/gi, this.sanitizePathSegment(vars.title ?? ''));

		// Braced date tokens first (e.g. {{YYYY}}) so inner YYYY is not left inside {{ }}.
		out = out
			.replace(/\{\{YYYY\}\}/gi, String(y))
			.replace(/\{\{MMMM\}\}/gi, monthLong[M0])
			.replace(/\{\{MMM\}\}/gi, monthShort[M0])
			.replace(/\{\{MM\}\}/gi, pad(M0 + 1))
			.replace(/\{\{DD\}\}/gi, pad(d))
			.replace(/\{\{HH\}\}/gi, pad(h))
			.replace(/\{\{mm\}\}/gi, pad(mi))
			.replace(/\{\{ss\}\}/gi, pad(s))
			.replace(/\{\{dddd\}\}/gi, dayLong[dayMs])
			.replace(/\{\{ddd\}\}/gi, dayShort[dayMs]);

		out = out
			.replace(/YYYY/g, String(y))
			.replace(/MMMM/g, monthLong[M0])
			.replace(/MMM/g, monthShort[M0])
			.replace(/MM/g, pad(M0 + 1))
			.replace(/DD/g, pad(d))
			.replace(/HH/g, pad(h))
			.replace(/mm/g, pad(mi))
			.replace(/ss/g, pad(s))
			.replace(/dddd/g, dayLong[dayMs])
			.replace(/ddd/g, dayShort[dayMs]);

		return out.replace(/^[\/\\]+/, '').replace(/\\/g, '/');
	}

	/** Format `settings.dateFormat` using the same token set as paths (for {{date}} in templates). */
	formatWithSettingsDatePattern(date: Date): string {
		return this.expandTimerPathTokens(this.settings.dateFormat, date, {});
	}

	applyTimerTemplateVariables(body: string, vars: { project?: string; title?: string; date?: Date }): string {
		const d = vars.date ?? new Date();
		const dateStr = this.formatWithSettingsDatePattern(d);
		return body
			.replace(/\{\{project\}\}/g, vars.project ?? '')
			.replace(/\{\{title\}\}/g, vars.title ?? '')
			.replace(/\{\{date\}\}/g, dateStr)
			.replace(/\{\{now\}\}/g, dateStr);
	}

	async ensureFolderPath(folderPath: string): Promise<void> {
		const normalized = folderPath.replace(/\\/g, '/').replace(/\/+$/, '').trim();
		if (!normalized) return;
		const existing = this.app.vault.getAbstractFileByPath(normalized);
		if (existing) return;
		const parent = normalized.split('/').slice(0, -1).join('/');
		if (parent) await this.ensureFolderPath(parent);
		await this.app.vault.createFolder(normalized);
	}

	/**
	 * Build vault-relative path for a new timer note.
	 * If defaultTimerSavePath ends with .md, it is a full path pattern; otherwise a folder pattern and a default filename is appended.
	 */
	buildTimerNoteRelativePath(now: Date, vars: { project: string; title: string }): string {
		const raw = this.settings.defaultTimerSavePath?.trim() ?? '';
		const defaultFile = `{{project}}-${this.formatDateForFileName(now)}.md`;
		let combined = raw;
		if (!combined) {
			combined = defaultFile;
		} else if (!/\.md$/i.test(combined)) {
			combined = `${combined.replace(/\/+$/, '')}/${defaultFile}`;
		}
		return this.expandTimerPathTokens(combined, now, vars);
	}

	async readAndApplyDefaultTimerTemplate(vars: { project: string; title: string; date: Date }): Promise<string> {
		const path = this.settings.defaultTimerTemplate?.trim();
		if (!path) {
			const pk = this.settings.projectKey;
			const ek = this.settings.entriesKey;
			const tagLine =
				this.settings.defaultTagOnNote.trim().length > 0
					? `tags: ["${this.normalizeTagValue(this.settings.defaultTagOnNote)}"]\n`
					: '';
			return (
				`---\n${tagLine}${pk}: ${vars.project ? JSON.stringify(vars.project) : '""'}\n${ek}: []\n---\n\n# ${vars.title || vars.project || 'Timer'}\n${FULCRUM_TIMER_FENCE_SNIPPET.trimStart()}`
			);
		}
		const f = this.app.vault.getAbstractFileByPath(path);
		if (!f || !(f instanceof TFile)) {
			throw new Error(`Default timer template not found: ${path}`);
		}
		const raw = await this.app.vault.read(f);
		// File templates: only substitute {{project}} / {{date}} / etc. Do not run path-style
		// token expansion on the whole body — it breaks Templater (e.g. tp.date.now("YYYY-MM-DD")).
		const body = this.applyTimerTemplateVariables(raw, vars);
		return body.replace(/```[\t ]*lapse\b/gim, `\`\`\`${FULCRUM_TIMER_CODE_BLOCK_LANG}`);
	}

	async openTimerNoteInNewTab(file: TFile): Promise<void> {
		await openMarkdownInMainWorkspaceTab(this.app, file);
	}

	async createTimerNoteFromContent(relativePath: string, body: string): Promise<TFile> {
		const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
		const lastSlash = normalized.lastIndexOf('/');
		const dir = lastSlash >= 0 ? normalized.slice(0, lastSlash) : '';
		const fileName = lastSlash >= 0 ? normalized.slice(lastSlash + 1) : normalized;
		if (!fileName.toLowerCase().endsWith('.md')) {
			throw new Error(`Timer save path must end with .md (got: ${fileName})`);
		}
		if (dir) await this.ensureFolderPath(dir);
		let finalPath = normalized;
		let n = 0;
		while (this.app.vault.getAbstractFileByPath(finalPath)) {
			n++;
			const base = fileName.slice(0, -3);
			finalPath = (dir ? `${dir}/` : '') + `${base}-${n}.md`;
		}
		return this.app.vault.create(finalPath, body);
	}

	getDefaultLabelForNewTimer(project: string, noteTitle: string): string {
		switch (this.settings.defaultLabelType) {
			case 'freeText':
				return this.settings.defaultLabelText?.trim() || project || noteTitle || 'Timer';
			case 'frontmatter':
				return project || noteTitle || 'Timer';
			case 'fileName':
				return this.settings.removeTimestampFromFileName ? this.removeTimestampFromFileName(noteTitle) : noteTitle;
			default:
				return project || noteTitle || 'Timer';
		}
	}

	async seedRunningTimerAndSave(file: TFile, label: string, project: string): Promise<void> {
		await this.loadEntriesFromFrontmatter(file.path);
		let pageData = this.timeData.get(file.path);
		if (!pageData) {
			pageData = { entries: [], totalTimeTracked: 0 };
			this.timeData.set(file.path, pageData);
		}
		const now = entryTimestampNow();
		const tags = this.getDefaultTags();
		const idx = pageData.entries.length;
		const entry: TimeEntry = {
			id: newTimerEntryId(),
			label,
			startTime: now,
			endTime: null,
			duration: 0,
			isPaused: false,
			tags
		};
		pageData.entries.push(entry);
		await this.runWithFrontmatterReloadSuppressed(file.path, async () => {
			if (project.trim()) {
				await this.mergeProjectIntoFrontmatter(file.path, project);
			}
			await this.updateFrontmatter(file.path);
			await this.addDefaultTagToNote(file.path);
			await this.ensureFulcrumTimerCodeBlockInNote(file.path);
		});
		this.refreshActivityPanel();
		this.updateStatusBar();
	}

	/**
	 * Quick-note Track Time: create a session note, start a running timer, do not open the note.
	 * Reuses the Quick Start path/template; entry label is always the typed title.
	 */
	async createAndStartQuickNoteTimer(params: {
		projectName: string;
		projectForFrontmatter: string;
		title: string;
	}): Promise<TFile> {
		const now = new Date();
		const title = params.title.trim();
		const projectName = params.projectName.trim() || title;
		const projectFm = params.projectForFrontmatter.trim() || projectName;
		const body = await this.readAndApplyDefaultTimerTemplate({
			project: projectFm,
			title,
			date: now,
		});
		const rel = this.buildTimerNoteRelativePath(now, {project: projectName, title});
		const file = await this.createTimerNoteFromContent(rel, body);
		const usesBlankMinimalNote = !this.settings.defaultTimerTemplate?.trim();
		if (usesBlankMinimalNote) {
			await this.seedRunningTimerAndSave(file, title, projectFm);
		} else {
			await this.startTimerInNote(file.path, {
				projectName: projectFm,
				noteTitle: title,
			});
		}
		return file;
	}

	async createQuickStartFromProject(project: string, projectSourcePath: string | null): Promise<void> {
		const now = new Date();
		const title = project;
		const body = await this.readAndApplyDefaultTimerTemplate({ project, title, date: now });
		const rel = this.buildTimerNoteRelativePath(now, { project, title });
		const file = await this.createTimerNoteFromContent(rel, body);
		// Only inject a running timer + Lapse frontmatter sync for the minimal blank note. If the user
		// configured a template file (e.g. Templater), the file content is authoritative — do not rewrite YAML.
		const usesBlankMinimalNote = !this.settings.defaultTimerTemplate?.trim();
		if (usesBlankMinimalNote) {
			const label = this.getDefaultLabelForNewTimer(project, file.basename);
			await this.seedRunningTimerAndSave(file, label, project);
		}
		await this.openTimerNoteInNewTab(file);
	}

	/** New note from a Quick Start / inline template file (does not auto-start a timer). */
	async createQuickStartFromTemplateFile(template: TFile, templateName: string): Promise<void> {
		const now = new Date();
		let project: string | null = null;
		try {
			project = await this.getProjectFromFrontmatter(template.path);
		} catch {
			project = null;
		}
		const projStr = project ?? '';
		const title = templateName;
		const rawBody = await this.app.vault.read(template);
		// Do not expand YYYY/MM/etc. over the full template — breaks Templater and other syntax.
		const body = this.applyTimerTemplateVariables(rawBody, { project: projStr, title, date: now });
		const rel = this.buildTimerNoteRelativePath(now, { project: projStr || title, title });
		const file = await this.createTimerNoteFromContent(rel, body);
		await this.openTimerNoteInNewTab(file);
	}

	async createNoteFromQuickStart(data: TemplateData, onNoteCreated?: () => void): Promise<void> {
		try {
			if (data.kind === 'project') {
				if (!data.project) return;
				await this.createQuickStartFromProject(data.project, data.projectSourcePath ?? null);
			} else if (data.template) {
				await this.createQuickStartFromTemplateFile(data.template, data.templateName);
			}
			onNoteCreated?.();
		} catch (e) {
			console.error('Fulcrum timer: create note from Quick Start failed:', e);
		}
	}

	async parseFrontmatterScalarFromPath(filePath: string, key: string): Promise<string | null> {
		const file = this.app.vault.getAbstractFileByPath(filePath);
		if (!file || !(file instanceof TFile)) return null;
		try {
			const content = await this.app.vault.read(file);
			const frontmatterRegex = /^---\n([\s\S]*?)\n---/;
			const match = content.match(frontmatterRegex);
			if (!match) return null;
			const lines = match[1].split('\n');
			for (const line of lines) {
				if (line.trim().startsWith(`${key}:`)) {
					let val = line.split(':').slice(1).join(':').trim();
					if (val) {
						val = val.replace(/\[\[/g, '').replace(/\]\]/g, '');
						val = val.replace(/^["']+|["']+$/g, '');
						val = val.trim();
					}
					return val || null;
				}
			}
		} catch {
			return null;
		}
		return null;
	}

	isQuickStartPlaceholder(value: string | null | undefined): boolean {
		const t = value?.trim() ?? "";
		if (!t) return true;
		return /<%[\s\S]*?%>/.test(t) || /\{\{[\s\S]*?\}\}/.test(t);
	}

	/** Strip wikilinks, quotes, and folder paths — keep the human project/area name. */
	displayQuickStartLabel(raw: string | null | undefined): string {
		if (!raw?.trim()) return "";
		let v = raw.trim();
		v = v.replace(/\[\[|\]\]/g, "");
		v = v.replace(/^["']+|["']+$/g, "");
		if (v.includes("/")) {
			const parts = v.split("/").filter(Boolean);
			v = parts[parts.length - 1] ?? v;
		}
		return v.replace(/\.md$/i, "").trim();
	}

	normalizeQuickStartGroupKey(label: string): string {
		return label.normalize("NFKC").replace(/\s+/g, " ").trim().toLowerCase();
	}

	resolveQuickStartProjectPath(data: TemplateData): string | null {
		if (data.projectSourcePath) {
			const indexed = this.host.vaultIndex.resolveProjectByPath(data.projectSourcePath);
			return indexed?.file.path ?? data.projectSourcePath;
		}
		if (!data.project || !data.template) return null;
		const link = data.project.replace(/\[\[|\]\]/g, "").trim();
		if (!link) return null;
		const dest =
			this.app.metadataCache.getFirstLinkpathDest(link, data.template.path) ??
			this.app.metadataCache.getFirstLinkpathDest(link, "");
		if (!(dest instanceof TFile)) return null;
		const indexed = this.host.vaultIndex.resolveProjectByPath(dest.path);
		return indexed?.file.path ?? dest.path;
	}

	quickStartGroupKey(data: TemplateData, groupBy: QuickStartGroupBy): string {
		if (groupBy === "project") {
			const path = this.resolveQuickStartProjectPath(data);
			if (path) return `project:${path}`;
			const label = data.groupValue ?? "No Project";
			if (label === "No Project") return "no-project";
			return `unresolved:${this.normalizeQuickStartGroupKey(label)}`;
		}
		const label =
			data.groupValue ?? (groupBy === "area" ? "Unassigned" : "No Project");
		return `${groupBy}:${this.normalizeQuickStartGroupKey(label)}`;
	}

	quickStartGroupLabel(data: TemplateData, groupBy: QuickStartGroupBy): string {
		if (groupBy === "project") {
			const path = this.resolveQuickStartProjectPath(data);
			if (path) {
				const indexed = this.host.vaultIndex.resolveProjectByPath(path);
				if (indexed) return indexed.name;
			}
			return data.groupValue ?? data.project ?? data.templateName ?? "No Project";
		}
		return data.groupValue ?? (groupBy === "area" ? "Unassigned" : "No Project");
	}

	private quickStartGroupValueForProject(
		project: IndexedProject,
		groupBy: QuickStartGroupBy,
	): string {
		switch (groupBy) {
			case "area":
				return (
					project.areaName?.trim() ||
					project.areaFile?.basename.replace(/\.md$/i, "") ||
					"Unassigned"
				);
			case "status": {
				const st = (project.status || "active").trim().toLowerCase();
				return st.replace(/\b\w/g, (c) => c.toUpperCase());
			}
			case "project":
			default:
				return project.name;
		}
	}

	async resolveQuickStartArea(
		projectRaw: string | null,
		areaRaw: string | null,
		contextPath: string,
	): Promise<string | null> {
		if (areaRaw && !this.isQuickStartPlaceholder(areaRaw)) {
			const label = this.displayQuickStartLabel(areaRaw);
			if (label) return label;
		}
		if (!projectRaw || this.isQuickStartPlaceholder(projectRaw)) return null;

		const link = projectRaw.replace(/\[\[|\]\]/g, "").trim();
		const projectFile =
			this.app.metadataCache.getFirstLinkpathDest(link, contextPath) ??
			this.app.metadataCache.getFirstLinkpathDest(link, "");
		if (!(projectFile instanceof TFile)) return null;

		const keys = [
			this.settings.quickStartAreaKey?.trim() || "area",
			this.host.settings.areaLinkField,
		].filter((k, i, arr) => k && arr.indexOf(k) === i);

		for (const key of keys) {
			const val = await this.parseFrontmatterScalarFromPath(projectFile.path, key);
			if (val && !this.isQuickStartPlaceholder(val)) {
				const label = this.displayQuickStartLabel(val);
				if (label) return label;
			}
		}
		return null;
	}

	getQuickStartGroupBy(): QuickStartGroupBy {
		const v = this.settings.quickStartGroupBy;
		if (v === "area" || v === "project" || v === "status") return v;
		return "project";
	}

	resolveQuickStartGroupByKey(groupBy: QuickStartGroupBy): string {
		switch (groupBy) {
			case "area":
				return (
					this.host.settings.areaLinkField?.trim() ||
					this.settings.quickStartAreaKey?.trim() ||
					"area"
				);
			case "status":
				return (
					this.host.settings.projectStatusField?.trim().replace(/:+$/u, "") || "status"
				);
			case "project":
			default:
				return this.settings.projectKey?.trim() || "project";
		}
	}

	async setQuickStartGroupBy(groupBy: QuickStartGroupBy): Promise<void> {
		if (this.getQuickStartGroupBy() === groupBy) return;
		this.settings.quickStartGroupBy = groupBy;
		await this.host.saveSettings();
		this.invalidateQuickStartCachesForIntegration();
	}

	async getProjectFolderQuickStartEntries(groupBy: QuickStartGroupBy): Promise<TemplateData[]> {
		const folderPath = this.settings.defaultProjectFolder?.trim().replace(/\/+$/, "");
		if (!folderPath) return [];

		const projects = this.host.vaultIndex
			.getActiveProjects(this.host.settings)
			.filter((p) => isUnderFolder(p.file.path, folderPath));

		const list: TemplateData[] = [];

		for (const p of projects) {
			const projectName = p.name;
			const groupValue =
				this.displayQuickStartLabel(this.quickStartGroupValueForProject(p, groupBy)) ||
				projectName;
			const area =
				p.areaName?.trim() ||
				p.areaFile?.basename.replace(/\.md$/i, "") ||
				null;
			const projectColor = p.color
				? resolveProjectAccentCss(p.color)
				: await this.getProjectColor(projectName);

			list.push({
				kind: "project",
				template: null,
				templateName: projectName,
				project: projectName,
				projectColor,
				groupValue,
				projectSourcePath: p.file.path,
				area,
				timerDescription: projectName,
			});
		}

		return list.sort((a, b) => a.templateName.localeCompare(b.templateName));
	}

	parseDatetimeLocal(value: string): number | null {
		if (!value) {
			return null;
		}
		const normalized = value.trim();
		// If string has Z or timezone offset, parse as UTC so GMT-written timestamps are correct everywhere
		if (/Z|[+-]\d{2}:?\d{2}$/.test(normalized)) {
			const parsed = new Date(normalized).getTime();
			return Number.isNaN(parsed) ? null : parsed;
		}
		const match = normalized.match(
			/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?$/
		);
		if (!match) {
			const fallback = new Date(normalized).getTime();
			return Number.isNaN(fallback) ? null : fallback;
		}
		const year = parseInt(match[1], 10);
		const month = parseInt(match[2], 10) - 1;
		const day = parseInt(match[3], 10);
		const hour = parseInt(match[4], 10);
		const minute = parseInt(match[5], 10);
		const second = match[6] ? parseInt(match[6], 10) : 0;
		return new Date(year, month, day, hour, minute, second).getTime();
	}

	/** Daybook mode: send this note's `timeData` entries to the server (see {@link DaybookTimerBackend.syncNote}). */
	private syncEntriesToDaybook(path: string): void {
		const pageData = this.timeData.get(path);
		if (!this.daybook || !pageData) return; // no local state for this note: never delete the server's
		for (const e of pageData.entries) this.coerceEntryTimestamps(e);
		this.daybook.syncNote(path, pageData.entries);
	}

	async updateFrontmatter(filePath: string) {
		const dataPath = this.resolveTimeDataPath(filePath) ?? filePath;
		const file =
			this.app.vault.getAbstractFileByPath(filePath) ??
			this.app.vault.getAbstractFileByPath(dataPath);
		if (!file || !(file instanceof TFile)) return;

		// Daybook mode: the entries go to the server; the note only keeps its summary fields below.
		if (this.daybook) this.syncEntriesToDaybook(this.timeData.has(dataPath) ? dataPath : file.path);

		return this.runWithFrontmatterReloadSuppressed(file.path, async () => {
			const pageData = this.timeData.get(dataPath) ?? this.timeData.get(file.path);
			if (!pageData) return;

			for (const entry of pageData.entries) this.coerceEntryTimestamps(entry);

			const content = await this.app.vault.read(file);
		
		// Calculate startTime (earliest start from all entries that have started)
		const startedEntries = pageData.entries.filter(e => e.startTime !== null);
		const startTime = startedEntries.length > 0 
			? Math.min(...startedEntries.map(e => e.startTime!))
			: null;

		// Calculate endTime (latest end from all completed entries)
		const completedEntries = pageData.entries.filter(e => e.endTime !== null);
		const endTime = completedEntries.length > 0
			? Math.max(...completedEntries.map(e => e.endTime!))
			: null;

		const totalTimeTracked = pageData.entries
			.filter(e => e.endTime !== null)
			.reduce((sum, e) => sum + e.duration, 0);
		const totalTimeFormatted = this.formatTimeAsHHMMSS(totalTimeTracked);

		const startTimeKey = this.settings.startTimeKey;
		const endTimeKey = this.settings.endTimeKey;
		const entriesKey = resolveEntriesWriteKey(this.settings);
		// Daybook mode leaves any entry arrays already in the note alone (the cleanup script removes them later).
		const entriesStripKeys = this.daybook ? new Set<string>() : new Set(allEntriesReadKeys(this.settings));
		const totalTimeKey = this.settings.totalTimeKey;

		// Build the Lapse frontmatter section as a string
		let lapseFrontmatter = '';
		
		const formattedStartTime = this.formatTimestampForFrontmatter(startTime);
		const formattedEndTime = this.formatTimestampForFrontmatter(endTime);
		// Daybook mode writes only the total: a note's own startTime/endTime (a meeting's scheduled time) stays.
		if (formattedStartTime && !this.daybook) {
			// Quote so Obsidian keeps these as strings instead of YAML Date objects.
			lapseFrontmatter += `${startTimeKey}: "${formattedStartTime}"\n`;
		}
		if (formattedEndTime && !this.daybook) {
			lapseFrontmatter += `${endTimeKey}: "${formattedEndTime}"\n`;
		}
		
		// TaskNotes-compatible timeEntries (description, startTime, endTime). Not in Daybook mode: entries live on the server.
		if (this.daybook) {
			// nothing: no `timeEntries` key is written, and an existing one is preserved
		} else if (pageData.entries.length > 0) {
			lapseFrontmatter += `${entriesKey}:\n`;
			for (const entry of pageData.entries) {
				const escapedLabel = entry.label.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
				lapseFrontmatter += `  - description: "${escapedLabel}"\n`;
				const start = this.formatTimestampForFrontmatter(parseTimerTimestampMs(entry.startTime));
				const end = this.formatTimestampForFrontmatter(parseTimerTimestampMs(entry.endTime));
				if (start) {
					lapseFrontmatter += `    startTime: "${start}"\n`;
				}
				if (end) {
					lapseFrontmatter += `    endTime: "${end}"\n`;
				}
				if (entry.tags?.length) {
					lapseFrontmatter += `    tags: [${entry.tags.map((t: string) => `"${t}"`).join(", ")}]\n`;
				}
			}
		} else {
			lapseFrontmatter += `${entriesKey}: []\n`;
		}
		
		lapseFrontmatter += `${totalTimeKey}: "${totalTimeFormatted}"\n`;

		// Check if frontmatter exists
		const frontmatterMatch = content.match(/^---\n([\s\S]*?)\n---/);
		
		if (frontmatterMatch) {
			const existingFM = frontmatterMatch[1];
			const lines = existingFM.split('\n');
			
			// Remove timer entry arrays (primary + legacy keys) and summary fields
			let inEntriesArray = false;
			const filteredLines = lines.filter(line => {
				const trimmed = line.trim();
				const lineIndent = line.length - line.trimStart().length;

				if (!inEntriesArray) {
					for (const key of entriesStripKeys) {
						if (trimmed.startsWith(`${key}:`)) {
							inEntriesArray = true;
							return false;
						}
					}
				}

				if (inEntriesArray) {
					if (trimmed === '') {
						return false;
					}
					if (lineIndent > 0) {
						return false;
					}
					inEntriesArray = false;
				}
				
				// Skip other Lapse fields. In Daybook mode an existing entry array stays in the note, so only
				// top-level lines may match: an indented `startTime:` belongs to one of its entries.
				if (this.daybook) {
					if (lineIndent === 0 && trimmed.startsWith(`${totalTimeKey}:`)) return false;
				} else if (trimmed.startsWith(`${startTimeKey}:`) ||
				    trimmed.startsWith(`${endTimeKey}:`) ||
				    trimmed.startsWith(`${totalTimeKey}:`)) {
					return false;
				}
				
				return true;
			});
			
			// Rebuild frontmatter with existing fields + new Lapse fields
			const newFM = filteredLines.join('\n') + '\n' + lapseFrontmatter;
			const newContent = content.replace(/^---\n[\s\S]*?\n---/, `---\n${newFM}---`);
			
			await this.app.vault.modify(file, newContent);
		} else {
			// No frontmatter exists, create new
			const newContent = `---\n${lapseFrontmatter}---\n\n${content}`;
			await this.app.vault.modify(file, newContent);
		}
		
		// Invalidate cache for this file since we just modified it
		this.invalidateCacheForFile(filePath);
		this.refreshActivityPanel();
		this.updateStatusBar();
		});
	}

	async activateView(): Promise<void> {
		await this.host.openActiveTimers();
	}

	async activateReportsView(): Promise<void> {
		await this.host.openTimeTracked("sessions");
	}

	async activateButtonsView(): Promise<void> {
		await this.host.openQuickStart();
	}

	async activateCalendarView(): Promise<void> {
		await this.host.openCalendar();
	}

	async activateGridView(): Promise<void> {
		await this.host.openTimeTracked("sessions");
	}

	async getActiveTimers(): Promise<Array<{ filePath: string; entry: TimeEntry }>> {
		if (this.daybook) {
			await this.daybook.ensureLoaded();
			const rows: Array<{ filePath: string; entry: TimeEntry }> = [];
			this.timeData.forEach((pageData, filePath) => {
				for (const entry of pageData.entries) if (isRunningTimerEntry(entry)) rows.push({ filePath, entry });
			});
			return this.dedupeActiveTimerRows(rows);
		}
		await this.ensureTimerCandidateIndex();
		const activeTimers: Array<{ filePath: string; entry: TimeEntry }> = [];

		// Entries already loaded in memory (normalized at every write, so no need to
		// re-normalize on this read — see loadEntriesFromFrontmatter / mutation sites).
		this.timeData.forEach((pageData, filePath) => {
			for (const entry of pageData.entries) {
				if (isRunningTimerEntry(entry)) {
					activeTimers.push({filePath, entry});
				}
			}
		});

		// Discover active timers in notes not yet loaded, limited to files whose
		// frontmatter is known (via the candidate index) to carry timer keys —
		// avoids a full vault scan on every call.
		for (const filePath of this.timerFrontmatterCandidates) {
			if (this.isFileExcluded(filePath) || this.timeData.has(filePath)) {
				continue;
			}
			const file = this.app.vault.getAbstractFileByPath(filePath);
			if (!(file instanceof TFile)) continue;
			const fm = this.app.metadataCache.getFileCache(file)?.frontmatter as
				| Record<string, unknown>
				| undefined;
			if (!this.frontmatterMayHaveActiveTimer(fm)) {
				continue;
			}
			await this.loadEntriesFromFrontmatter(filePath);
			const pageData = this.timeData.get(filePath);
			if (!pageData) continue;
			pageData.entries.forEach((entry) => {
				if (isRunningTimerEntry(entry)) {
					activeTimers.push({filePath, entry});
				}
			});
		}

		return this.dedupeActiveTimerRows(activeTimers);
	}

	/** Build the timer-frontmatter candidate index once; safe to call repeatedly. */
	private async ensureTimerCandidateIndex(): Promise<void> {
		if (this.timerCandidateIndexReady) return;
		if (this.timerCandidateIndexBuilding) {
			await this.timerCandidateIndexBuilding;
			return;
		}
		this.timerCandidateIndexBuilding = this.buildTimerCandidateIndex();
		await this.timerCandidateIndexBuilding;
	}

	private async buildTimerCandidateIndex(): Promise<void> {
		try {
			const files = this.app.vault.getMarkdownFiles();
			let scanned = 0;
			for (const file of files) {
				if (this.isFileExcluded(file.path)) continue;
				const fm = this.app.metadataCache.getFileCache(file)?.frontmatter as
					| Record<string, unknown>
					| undefined;
				if (this.fileHasTimerFrontmatter(fm)) {
					this.timerFrontmatterCandidates.add(file.path);
				}
				scanned += 1;
				if (scanned % 32 === 0) {
					await new Promise<void>((resolve) => window.setTimeout(resolve, 0));
				}
			}
		} finally {
			this.timerCandidateIndexReady = true;
			this.timerCandidateIndexBuilding = null;
		}
	}

	/** Active timers whose note is this project or whose frontmatter project links here. */
	async getActiveTimersForProject(
		projectPath: string,
	): Promise<Array<{filePath: string; entry: TimeEntry}>> {
		const normalized = normalizePath(projectPath);
		const all = await this.getActiveTimers();
		const filtered: Array<{filePath: string; entry: TimeEntry}> = [];

		for (const row of all) {
			if (normalizePath(row.filePath) === normalized) {
				filtered.push(row);
				continue;
			}
			const link = await this.resolveProjectLink(row.filePath);
			if (link && normalizePath(link.projectPath) === normalized) {
				filtered.push(row);
			}
		}

		return filtered;
	}

	/** Fast project filter using in-memory timer state + metadata cache (no vault scan). */
	listActiveTimersForProjectInMemory(
		projectPath: string,
	): Array<{filePath: string; entry: TimeEntry}> {
		const normalized = normalizePath(projectPath);
		const rows: Array<{filePath: string; entry: TimeEntry}> = [];

		for (const row of this.listActiveTimersInMemory()) {
			if (normalizePath(row.filePath) === normalized) {
				rows.push(row);
				continue;
			}
			const file = this.app.vault.getAbstractFileByPath(row.filePath);
			if (!(file instanceof TFile)) continue;
			const fm = this.app.metadataCache.getFileCache(file)?.frontmatter as
				| Record<string, unknown>
				| undefined;
			const projectRaw = fm?.[this.settings.projectKey];
			if (typeof projectRaw !== "string" || !projectRaw.trim()) continue;
			const link = projectRaw.replace(/\[\[|\]\]/g, "").trim();
			const dest =
				this.app.metadataCache.getFirstLinkpathDest(link, row.filePath) ??
				this.app.metadataCache.getFirstLinkpathDest(link, "");
			if (dest instanceof TFile && normalizePath(dest.path) === normalized) {
				rows.push(row);
			}
		}

		return rows;
	}

	/** Resolve the `timeData` map key for a note path (handles normalizePath drift). */
	private resolveTimeDataPath(filePath: string): string | undefined {
		if (this.timeData.has(filePath)) return filePath;
		const normalized = normalizePath(filePath);
		if (this.timeData.has(normalized)) return normalized;
		for (const key of this.timeData.keys()) {
			if (normalizePath(key) === normalized) return key;
		}
		return undefined;
	}

	private coerceEntryTimestamps(entry: TimeEntry): void {
		const start = parseTimerTimestampMs(entry.startTime);
		const end = parseTimerTimestampMs(entry.endTime);
		entry.startTime = start;
		entry.endTime = end;
	}

	/** Active timers from in-memory `timeData` only (normalized, one row per note). */
	findActiveEntryForFile(filePath: string): TimeEntry | null {
		const wanted = normalizePath(filePath);
		for (const row of this.listActiveTimersInMemory()) {
			if (normalizePath(row.filePath) === wanted) return row.entry;
		}
		return null;
	}

	/**
	 * Shift the active timer start time by `offsetMinutes` (-5 = started earlier / more elapsed).
	 * Persists to the note frontmatter. Returns false when no active timer or guard rejects.
	 */
	async adjustActiveTimerStart(
		filePath: string,
		offsetMinutes: number,
		entryId?: string,
	): Promise<boolean> {
		const minutes = Number(offsetMinutes);
		if (!Number.isFinite(minutes) || minutes === 0) return false;

		let dataPath = this.resolveTimeDataPath(filePath);
		if (!dataPath) {
			await this.loadEntriesFromFrontmatter(filePath);
			dataPath = this.resolveTimeDataPath(filePath) ?? filePath;
		}
		let pageData = dataPath ? this.timeData.get(dataPath) : undefined;
		if (!pageData) return false;

		for (const entry of pageData.entries) this.coerceEntryTimestamps(entry);

		const running = pageData.entries.filter(isRunningTimerEntry);
		const active =
			(entryId ? running.find((e) => e.id === entryId) : undefined) ??
			running[0];
		const startMs = active ? parseTimerTimestampMs(active.startTime) : null;
		if (!active || startMs == null) return false;

		const newStartTime = shiftRunningTimerStart(startMs, minutes);
		if (newStartTime == null) {
			if (minutes < 0) {
				new Notice("Can't subtract more time than has elapsed.");
			}
			return false;
		}

		active.startTime = newStartTime;
		await this.updateFrontmatter(dataPath);
		this.refreshTimerWidgetsForFile(dataPath);
		if (dataPath !== filePath) this.refreshTimerWidgetsForFile(filePath);
		return true;
	}

	/**
	 * Entries are normalized at every write into `timeData` (loadEntriesFromFrontmatter,
	 * plus guarded single-entry pushes/mutations elsewhere), so this read path doesn't
	 * re-normalize — it's called on a 1s tick by every mounted Active Timers panel and
	 * used to iterate every note the plugin has ever touched this session.
	 */
	listActiveTimersInMemory(): Array<{filePath: string; entry: TimeEntry}> {
		const rows: Array<{filePath: string; entry: TimeEntry}> = [];
		this.timeData.forEach((pageData, filePath) => {
			for (const entry of pageData.entries) {
				if (isRunningTimerEntry(entry)) {
					rows.push({filePath, entry});
				}
			}
		});
		return this.dedupeActiveTimerRows(rows);
	}

	/** One card per note; drop duplicate entry ids from legacy dual-key frontmatter. */
	private dedupeActiveTimerRows(
		rows: Array<{filePath: string; entry: TimeEntry}>,
	): Array<{filePath: string; entry: TimeEntry}> {
		const byPath = new Map<string, {filePath: string; entry: TimeEntry}>();
		const seenIds = new Set<string>();
		for (const row of rows) {
			if (seenIds.has(row.entry.id)) continue;
			seenIds.add(row.entry.id);
			const cur = byPath.get(row.filePath);
			if (!cur || (row.entry.startTime ?? 0) >= (cur.entry.startTime ?? 0)) {
				byPath.set(row.filePath, row);
			}
		}
		return [...byPath.values()];
	}

	async stopAllActiveEntriesInFile(filePath: string): Promise<boolean> {
		let pageData = this.timeData.get(filePath);
		if (!pageData) {
			await this.loadEntriesFromFrontmatter(filePath);
			pageData = this.timeData.get(filePath);
			if (!pageData) return false;
		}
		const actives = pageData.entries.filter(
			(e) => e.startTime !== null && e.endTime === null,
		);
		if (actives.length === 0) return false;
		const now = entryTimestampNow();
		for (const entry of actives) {
			entry.endTime = now;
			entry.duration += now - entry.startTime!;
		}
		pageData.totalTimeTracked = pageData.entries.reduce((sum, e) => sum + e.duration, 0);
		await this.updateFrontmatter(filePath);
		const pendingReload = this.timerEntryReloadHandles.get(filePath);
		if (pendingReload != null) {
			window.clearTimeout(pendingReload);
			this.timerEntryReloadHandles.delete(filePath);
		}
		const file = this.app.vault.getAbstractFileByPath(filePath);
		if (file instanceof TFile) {
			const fm = this.app.metadataCache.getFileCache(file)?.frontmatter as
				| Record<string, unknown>
				| undefined;
			const projectRaw = fm?.[this.settings.projectKey];
			const project = typeof projectRaw === "string" ? projectRaw : null;
			this.entryCache[filePath] = {
				lastModified: file.stat.mtime,
				entries: pageData.entries,
				project,
				totalTime: pageData.totalTimeTracked,
			};
		}
		this.refreshTimerWidgetsForFile(filePath);
		this.updateStatusBar();
		return true;
	}

	private fileHasTimerFrontmatter(fm: Record<string, unknown> | undefined): boolean {
		if (!fm) return false;
		for (const key of allEntriesReadKeys(this.settings)) {
			const raw = fm[key];
			if (Array.isArray(raw) && raw.length > 0) return true;
		}
		const startKey = this.settings.startTimeKey.trim();
		if (startKey && fm[startKey] != null && String(fm[startKey]).trim()) return true;
		return false;
	}

	private frontmatterMayHaveActiveTimer(fm: Record<string, unknown> | undefined): boolean {
		if (!fm) return false;
		for (const key of allEntriesReadKeys(this.settings)) {
			const raw = fm[key];
			if (!Array.isArray(raw)) continue;
			for (const item of raw) {
				if (!item || typeof item !== "object") continue;
				const o = item as Record<string, unknown>;
				const start = o.start ?? o.startTime;
				const end = o.end ?? o.endTime;
				if (start != null && String(start).trim() && (end == null || !String(end).trim())) {
					return true;
				}
			}
		}
		return false;
	}

	syncLongRunningReminder(): void {
		this.stopLongRunningReminder();
		const minutes = Math.max(0, Number(this.settings.longRunningReminderMinutes) || 0);
		if (minutes <= 0) return;
		void this.tickLongRunningReminders();
		this.longRunningReminderInterval = window.setInterval(() => {
			void this.tickLongRunningReminders();
		}, 60_000);
	}

	private stopLongRunningReminder(): void {
		if (this.longRunningReminderInterval != null) {
			window.clearInterval(this.longRunningReminderInterval);
			this.longRunningReminderInterval = null;
		}
	}

	private async tickLongRunningReminders(): Promise<void> {
		const intervalMinutes = Math.max(0, Number(this.settings.longRunningReminderMinutes) || 0);
		if (intervalMinutes <= 0) return;

		const rows = await this.getActiveTimers();
		const liveKeys = new Set<string>();
		for (const {filePath, entry} of rows) {
			const start = parseTimerTimestampMs(entry.startTime);
			if (start == null) continue;
			const key = longRunningReminderKey(filePath, start);
			liveKeys.add(key);
			const elapsed = this.getActiveEntryElapsedMs(entry);
			const bucket = shouldNotifyLongRunning(
				this.longRunningLastNotified.get(key),
				elapsed,
				intervalMinutes,
			);
			if (bucket == null) continue;
			this.longRunningLastNotified.set(key, bucket);
			const project = await this.resolveProjectLink(filePath);
			const noteName = this.removeTimestampFromFileName(
				filePath.split("/").pop()?.replace(/\.md$/i, "") ?? filePath,
			);
			const label = entry.label?.trim() || noteName;
			new Notice(
				formatLongRunningNotice({
					label,
					project: project?.displayName ?? null,
					elapsed: this.formatTimeForTimerDisplay(elapsed),
				}),
				0,
			);
		}
		for (const key of [...this.longRunningLastNotified.keys()]) {
			if (!liveKeys.has(key)) this.longRunningLastNotified.delete(key);
		}
	}

	async onunload() {

		// Clean up status bar interval
		if (this.statusBarUpdateInterval) {
			window.clearInterval(this.statusBarUpdateInterval);
			this.statusBarUpdateInterval = null;
		}
		this.stopLongRunningReminder();

		for (const id of this.timerEntryReloadHandles.values()) {
			window.clearTimeout(id);
		}
		this.timerEntryReloadHandles.clear();
		
		// Wait for any pending cache saves to complete
		if (this.pendingSaves.length > 0) {
			console.log(`Fulcrum timer: Waiting for ${this.pendingSaves.length} pending save(s) to complete...`);
			await Promise.all(this.pendingSaves);
		}
		
		// If there's a debounced save pending, trigger it immediately
		if (this.cacheSaveTimeout) {
			clearTimeout(this.cacheSaveTimeout);
			const data = (await this.loadData()) as Record<string, unknown>;
			delete data.entryCache;
			data.timerEntryCache = this.entryCache;
			await this.saveData(data);
			this.cacheSaveTimeout = null;
		}
		
		console.log('Unloading Fulcrum timer module');
	}

	async saveTimerSettings(): Promise<void> {
		await this.host.saveSettings();
	}

	async saveCache() {
		if (this.daybook) return; // the entry cache is a vault-mode thing; don't write it to the synced data.json
		// Debounce cache saves to avoid excessive writes
		if (this.cacheSaveTimeout) {
			clearTimeout(this.cacheSaveTimeout);
		}

		// Create a promise that resolves when the save completes
		const savePromise = new Promise<void>((resolve) => {
			this.cacheSaveTimeout = window.setTimeout(async () => {
				try {
					// Save cache separately from settings
					const data = (await this.loadData()) as Record<string, unknown>;
					delete data.entryCache;
					data.timerEntryCache = this.entryCache;
					await this.saveData(data);
				} finally {
					this.cacheSaveTimeout = null;
					// Remove from pending saves
					const index = this.pendingSaves.indexOf(savePromise);
					if (index > -1) {
						this.pendingSaves.splice(index, 1);
					}
					resolve();
				}
			}, 2000); // Wait 2 seconds before saving
		});

		// Track this save operation
		this.pendingSaves.push(savePromise);
		return savePromise;
	}

	invalidateCacheForFile(filePath: string) {
		// Remove file from cache - will be re-indexed on next access
		delete this.entryCache[filePath];
		this.plannedDayCache.delete(filePath);
	}

	/** Local calendar day YYYY-MM-DD */
	localDateIso(d: Date): string {
		const pad = (n: number) => String(n).padStart(2, '0');
		return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
	}

	getPlannedDayNotePath(isoDate: string): string {
		const folder = this.settings.plannedBlocksFolder.replace(/\/+$/, '');
		return `${folder}/${isoDate}.md`;
	}

	async ensurePlannedBlocksFolder(): Promise<void> {
		const folder = this.settings.plannedBlocksFolder.replace(/\/+$/, '');
		if (!folder) return;
		const existing = this.app.vault.getAbstractFileByPath(folder);
		if (existing instanceof TFolder) return;
		await this.app.vault.createFolder(folder).catch(() => {
			/* may already exist */
		});
	}

	normalizePlannedRow(
		row: Record<string, unknown>,
		filePath: string,
		iso: string,
		index: number,
	): PlannedBlock | null {
		const label = typeof row.label === 'string' ? row.label : 'Untitled';
		let startMs: number | null = null;
		let endMs: number | null = null;
		const s = row.start;
		const e = row.end;
		if (typeof s === 'number') startMs = s;
		else if (typeof s === 'string') startMs = this.parseDatetimeLocal(s);
		if (typeof e === 'number') endMs = e;
		else if (typeof e === 'string') endMs = this.parseDatetimeLocal(e);
		if (startMs === null || endMs === null || endMs <= startMs) return null;
		const id =
			typeof row.id === 'string' && row.id.trim()
				? row.id.trim()
				: `pb-${iso}-${index}-${startMs}`;
		let project: string | null = null;
		if (typeof row.project === 'string' && row.project.trim()) project = row.project.trim();
		let tags: string[] = [];
		if (Array.isArray(row.tags)) {
			tags = row.tags.map((t) => String(t)).filter(Boolean);
		}
		return { id, label, startTime: startMs, endTime: endMs, project, tags };
	}

	parsePlannedBlocksFromFrontmatter(file: TFile, iso: string): PlannedBlock[] {
		const key = this.settings.plannedBlocksKey;
		const fm = this.app.metadataCache.getFileCache(file)?.frontmatter as Record<string, unknown> | undefined;
		const raw = fm?.[key];
		if (!Array.isArray(raw)) return [];
		const out: PlannedBlock[] = [];
		raw.forEach((item, index) => {
			if (item && typeof item === 'object' && !Array.isArray(item)) {
				const b = this.normalizePlannedRow(item as Record<string, unknown>, file.path, iso, index);
				if (b) out.push(b);
			}
		});
		return out;
	}

	async loadPlannedBlocksForDay(iso: string): Promise<PlannedBlock[]> {
		const path = this.getPlannedDayNotePath(iso);
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) return [];
		const cached = this.plannedDayCache.get(path);
		if (cached && cached.mtime === file.stat.mtime) return cached.blocks.map((b) => ({ ...b }));
		let blocks = this.parsePlannedBlocksFromFrontmatter(file, iso);
		if (blocks.length === 0) {
			const content = await this.app.vault.read(file);
			blocks = this.parsePlannedBlocksFromFileContent(content, file.path, iso);
		}
		this.plannedDayCache.set(path, { mtime: file.stat.mtime, blocks: blocks.map((b) => ({ ...b })) });
		return blocks.map((b) => ({ ...b }));
	}

	/** Fallback when metadata cache has not parsed planner YAML yet. */
	parsePlannedBlocksFromFileContent(content: string, filePath: string, iso: string): PlannedBlock[] {
		const key = this.settings.plannedBlocksKey;
		const frontmatterRegex = /^---\n([\s\S]*?)\n---/;
		const match = content.match(frontmatterRegex);
		if (!match) return [];
		const lines = match[1].split('\n');
		let inArr = false;
		const rows: Record<string, unknown>[] = [];
		let cur: Record<string, unknown> | null = null;
		for (const originalLine of lines) {
			const trimmed = originalLine.trim();
			const indent = originalLine.length - originalLine.trimStart().length;
			if (trimmed.startsWith(`${key}:`)) {
				inArr = true;
				continue;
			}
			if (!inArr) continue;
			if (trimmed && indent === 0 && !trimmed.startsWith('-')) {
				break;
			}
			if (trimmed.startsWith('- ')) {
				if (cur) rows.push(cur);
				cur = {};
				const rest = trimmed.slice(1).trim();
				const kv = rest.split(':');
				if (kv.length >= 2) {
					const k = kv[0].trim();
					const v = rest.slice(rest.indexOf(':') + 1).trim();
					if (k === 'label') cur.label = v.replace(/^["']|["']$/g, '');
				}
				continue;
			}
			if (cur && trimmed.includes(':')) {
				const colon = trimmed.indexOf(':');
				const k = trimmed.slice(0, colon).trim();
				const v = trimmed.slice(colon + 1).trim();
				if (k === 'id') cur.id = v.replace(/^["']|["']$/g, '');
				else if (k === 'label') cur.label = v.replace(/^["']|["']$/g, '');
				else if (k === 'start') cur.start = v;
				else if (k === 'end') cur.end = v;
				else if (k === 'project') cur.project = v.replace(/^["']|["']$/g, '');
			}
		}
		if (cur) rows.push(cur);
		const out: PlannedBlock[] = [];
		rows.forEach((row, index) => {
			const b = this.normalizePlannedRow(row, filePath, iso, index);
			if (b) out.push(b);
		});
		return out;
	}

	async savePlannedBlocksToDay(iso: string, blocks: PlannedBlock[]): Promise<void> {
		await this.ensurePlannedBlocksFolder();
		const path = this.getPlannedDayNotePath(iso);
		const key = this.settings.plannedBlocksKey;
		let yaml = `${key}:\n`;
		if (blocks.length === 0) {
			yaml += `  []\n`;
		} else {
			for (const b of blocks) {
				const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
				yaml += `  - id: "${esc(b.id)}"\n`;
				yaml += `    label: "${esc(b.label)}"\n`;
				yaml += `    start: ${this.formatForDatetimeLocal(b.startTime)}\n`;
				yaml += `    end: ${this.formatForDatetimeLocal(b.endTime)}\n`;
				if (b.project) yaml += `    project: "${esc(b.project)}"\n`;
				if (b.tags.length > 0) {
					yaml += `    tags: [${b.tags.map((t) => `"${esc(t)}"`).join(', ')}]\n`;
				}
			}
		}
		const body = `# Planner — ${iso}\n\nPlanned time blocks (not logged work until you start a timer).\n`;
		const full = `---\n${yaml}---\n\n${body}`;
		const existing = this.app.vault.getAbstractFileByPath(path);
		if (existing instanceof TFile) {
			await this.app.vault.modify(existing, full);
		} else {
			await this.app.vault.create(path, full);
		}
		this.invalidateCacheForFile(path);
	}

	async getAllPlannedInRange(
		startDate: Date,
		endDate: Date,
	): Promise<Array<{ file: TFile; block: PlannedBlock; dateIso: string }>> {
		const out: Array<{ file: TFile; block: PlannedBlock; dateIso: string }> = [];
		const cur = new Date(startDate);
		cur.setHours(0, 0, 0, 0);
		const end = new Date(endDate);
		end.setHours(23, 59, 59, 999);
		while (cur <= end) {
			const iso = this.localDateIso(cur);
			const blocks = await this.loadPlannedBlocksForDay(iso);
			const path = this.getPlannedDayNotePath(iso);
			const file = this.app.vault.getAbstractFileByPath(path);
			if (!(file instanceof TFile)) {
				cur.setDate(cur.getDate() + 1);
				continue;
			}
			const rangeStart = startDate.getTime();
			const rangeEnd = endDate.getTime();
			for (const block of blocks) {
				if (block.startTime <= rangeEnd && block.endTime >= rangeStart) {
					out.push({ file, block, dateIso: iso });
				}
			}
			cur.setDate(cur.getDate() + 1);
		}
		return out;
	}

	toPlannedBlockPublic(block: PlannedBlock, dateIso: string, plannerPath: string): PlannedBlockPublic {
		return {
			id: block.id,
			label: block.label,
			startTime: block.startTime,
			endTime: block.endTime,
			dateIso,
			project: block.project,
			tags: [...block.tags],
			plannerNotePath: plannerPath,
		};
	}

	async listPlannedBlocksInRangeApi(startMs: number, endMs: number): Promise<PlannedBlockPublic[]> {
		const start = new Date(startMs);
		const end = new Date(endMs);
		const rows = await this.getAllPlannedInRange(start, end);
		return rows.map((r) => this.toPlannedBlockPublic(r.block, r.dateIso, r.file.path));
	}

	async upsertPlannedBlockApi(input: PlannedBlockUpsertInput): Promise<PlannedBlockPublic> {
		const iso = input.dateIso.slice(0, 10);
		const blocks = await this.loadPlannedBlocksForDay(iso);
		const id =
			input.id?.trim() || `pb-${iso}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
		const next: PlannedBlock = {
			id,
			label: input.label.trim() || 'Untitled',
			startTime: input.startTime,
			endTime: input.endTime,
			project: input.project ?? null,
			tags: input.tags ? [...input.tags] : [],
		};
		const idx = blocks.findIndex((b) => b.id === id);
		if (idx >= 0) blocks[idx] = next;
		else blocks.push(next);
		await this.savePlannedBlocksToDay(iso, blocks);
		return this.toPlannedBlockPublic(next, iso, this.getPlannedDayNotePath(iso));
	}

	async deletePlannedBlockApi(id: string, dateIso: string): Promise<void> {
		const iso = dateIso.slice(0, 10);
		const blocks = await this.loadPlannedBlocksForDay(iso);
		const filtered = blocks.filter((b) => b.id !== id);
		if (filtered.length === blocks.length) return;
		await this.savePlannedBlocksToDay(iso, filtered);
	}

	async updatePlannedBlockTimes(iso: string, blockId: string, startMs: number, endMs: number): Promise<void> {
		const blocks = await this.loadPlannedBlocksForDay(iso);
		const idx = blocks.findIndex((b) => b.id === blockId);
		if (idx < 0) return;
		blocks[idx] = { ...blocks[idx], startTime: startMs, endTime: endMs };
		await this.savePlannedBlocksToDay(iso, blocks);
	}

	/** Move or reschedule a planned block (same or different calendar day). */
	async movePlannedBlock(
		fromIso: string,
		block: PlannedBlock,
		newStart: number,
		newEnd: number,
		toIso: string,
	): Promise<void> {
		const updated: PlannedBlock = { ...block, startTime: newStart, endTime: newEnd };
		if (fromIso === toIso) {
			const blocks = await this.loadPlannedBlocksForDay(fromIso);
			const idx = blocks.findIndex((b) => b.id === block.id);
			if (idx >= 0) {
				blocks[idx] = updated;
				await this.savePlannedBlocksToDay(fromIso, blocks);
			}
			return;
		}
		const fromBlocks = (await this.loadPlannedBlocksForDay(fromIso)).filter((b) => b.id !== block.id);
		await this.savePlannedBlocksToDay(fromIso, fromBlocks);
		const toBlocks = await this.loadPlannedBlocksForDay(toIso);
		const rest = toBlocks.filter((b) => b.id !== block.id);
		rest.push(updated);
		await this.savePlannedBlocksToDay(toIso, rest);
	}

	/** Reschedule a logged timer entry to a new local start time (preserves duration when ended). */
	async rescheduleLoggedEntry(
		filePath: string,
		entryId: string,
		newStartMs: number,
	): Promise<void> {
		const file = this.app.vault.getAbstractFileByPath(filePath);
		if (!(file instanceof TFile)) return;
		const {entries} = await this.getCachedOrLoadEntries(filePath);
		const entryIndex = entries.findIndex((e) => e.id === entryId);
		if (entryIndex < 0) return;
		const entry = entries[entryIndex]!;
		const duration =
			entry.endTime != null && entry.startTime != null
				? entry.endTime - entry.startTime
				: entry.duration > 0
					? entry.duration
					: 30 * 60 * 1000;
		entry.startTime = newStartMs;
		if (entry.endTime != null) {
			entry.endTime = newStartMs + duration;
			entry.duration = duration;
		}
		await this.updateFrontmatter(filePath);
	}

	async getCachedOrLoadEntries(filePath: string): Promise<{ entries: TimeEntry[]; project: string | null; totalTime: number }> {
		const file = this.app.vault.getAbstractFileByPath(filePath);
		if (!file || !(file instanceof TFile)) {
			return { entries: [], project: null, totalTime: 0 };
		}

		if (this.daybook) {
			await this.daybook.ensureLoaded();
			const entries = this.daybook.entriesFor(filePath);
			const totalTime = entries.filter((e) => e.endTime !== null).reduce((sum, e) => sum + e.duration, 0);
			return { entries, project: await this.getProjectFromFrontmatter(filePath), totalTime };
		}

		// Use Obsidian's metadata cache to get file modification time instantly
		const fileCache = this.app.metadataCache.getFileCache(file);
		const currentMtime = file.stat.mtime;
		const cached = this.entryCache[filePath];

		// Check if cache is valid using mtime (instant check, no disk I/O)
		if (cached && cached.lastModified === currentMtime) {
			// Cache hit - return cached data instantly
			return {
				entries: cached.entries,
				project: cached.project,
				totalTime: cached.totalTime
			};
		}

		// Cache miss or stale - load from frontmatter (only when needed)
		await this.loadEntriesFromFrontmatter(filePath);
		const pageData = this.timeData.get(filePath);
		const project = await this.getProjectFromFrontmatter(filePath);
		
		const entries = pageData ? pageData.entries : [];
		const totalTime = pageData ? pageData.totalTimeTracked : 0;

		// Update in-memory cache
		this.entryCache[filePath] = {
			lastModified: currentMtime,
			entries: entries,
			project: project,
			totalTime: totalTime
		};

		// Debounced save to disk (non-blocking)
		this.saveCache();

		return { entries, project, totalTime };
	}

	async getTrackedNotesWithEntries(): Promise<NoteEntryGroup[]> {
		const results: NoteEntryGroup[] = [];
		if (this.daybook) {
			await this.daybook.ensureLoaded();
			for (const path of this.daybook.paths()) {
				const file = this.app.vault.getAbstractFileByPath(path);
				if (!(file instanceof TFile) || this.isFileExcluded(path)) continue;
				const entries = this.daybook.entriesFor(path);
				if (entries.length > 0) results.push({ file, entries });
			}
			results.sort((a, b) => a.file.path.localeCompare(b.file.path));
			return results;
		}
		const markdownFiles = this.app.vault.getMarkdownFiles();

		for (const file of markdownFiles) {
			const filePath = file.path;
			if (this.isFileExcluded(filePath)) {
				continue;
			}

			const { entries } = await this.getCachedOrLoadEntries(filePath);
			if (entries.length > 0) {
				results.push({ file, entries });
			}
		}

		results.sort((a, b) => a.file.path.localeCompare(b.file.path));
		return results;
	}

	async getTemplateDataList(): Promise<TemplateData[]> {
		const templateDataList: TemplateData[] = [];
		const groupBy = this.getQuickStartGroupBy();
		const groupByKey = this.resolveQuickStartGroupByKey(groupBy);

		const templateFolder = this.settings.timerButtonTemplatesFolder?.trim();
		if (templateFolder) {
			const normalizedFolder = templateFolder.endsWith('/') ? templateFolder : `${templateFolder}/`;
			const files = this.app.vault.getMarkdownFiles();
			const templates = files.filter(file => file.path.startsWith(normalizedFolder));

			const areaKey = this.settings.quickStartAreaKey?.trim() || 'area';
			const entryKey = this.settings.quickStartEntryKey?.trim() || 'entry';

			for (const template of templates) {
				let project: string | null = null;
				let projectSourcePath: string | null = null;
				let projectColor: string | null = null;
				let groupValue: string | null = null;
				let area: string | null = null;
				let timerDescription: string | null = template.basename;

				try {
					const content = await this.app.vault.read(template);
					const frontmatterRegex = /---\n([\s\S]*?)\n---/;
					const match = content.match(frontmatterRegex);

					if (match) {
						const frontmatter = match[1];
						const lines = frontmatter.split('\n');

						const parseKey = (key: string): string | null => {
							for (const line of lines) {
								if (line.trim().startsWith(`${key}:`)) {
									let val = line.split(':').slice(1).join(':').trim();
									if (val) {
										val = val.replace(/\[\[/g, '').replace(/\]\]/g, '');
										val = val.replace(/^["']+|["']+$/g, '');
										val = val.trim();
									}
									return val || null;
								}
							}
							return null;
						};

						const projectRaw = parseKey(this.settings.projectKey);
						project = projectRaw;
						groupValue =
							groupBy === "project" ? projectRaw : parseKey(groupByKey);
						if (projectRaw && !this.isQuickStartPlaceholder(projectRaw)) {
							const link = projectRaw.replace(/\[\[|\]\]/g, "").trim();
							const dest =
								this.app.metadataCache.getFirstLinkpathDest(link, template.path) ??
								this.app.metadataCache.getFirstLinkpathDest(link, "");
							if (dest instanceof TFile) {
								const indexed = this.host.vaultIndex.resolveProjectByPath(dest.path);
								projectSourcePath = indexed?.file.path ?? dest.path;
							}
						}
						const areaKeys = [
							areaKey,
							this.host.settings.areaLinkField,
						].filter((k, i, arr) => k && arr.indexOf(k) === i);
						for (const key of areaKeys) {
							area = parseKey(key);
							if (area && !this.isQuickStartPlaceholder(area)) break;
							area = null;
						}
						const entryVal = parseKey(entryKey) ?? parseKey("description");
						if (entryVal && !this.isQuickStartPlaceholder(entryVal)) {
							timerDescription = entryVal.trim();
						}
					}

					project = project ? this.displayQuickStartLabel(project) : null;
					groupValue = groupValue
						? this.displayQuickStartLabel(groupValue)
						: groupBy === "project"
							? project
							: null;
					if (!groupValue) groupValue = "No Project";
					area = await this.resolveQuickStartArea(project, area, template.path);

					if (project) {
						projectColor = await this.getProjectColor(project);
					}
				} catch (error) {
					console.error("Error reading template for Quick Start:", error);
				}

				templateDataList.push({
					kind: "template",
					template,
					templateName: template.basename,
					project,
					projectColor,
					groupValue,
					projectSourcePath,
					area,
					timerDescription,
				});
			}
		}

		templateDataList.push(...(await this.getProjectFolderQuickStartEntries(groupBy)));

		const seenTemplatePaths = new Set<string>();
		const seenProjectPaths = new Set<string>();
		const deduped: TemplateData[] = [];
		for (const data of templateDataList) {
			if (data.kind === "template" && data.template) {
				if (seenTemplatePaths.has(data.template.path)) continue;
				seenTemplatePaths.add(data.template.path);
			} else if (data.kind === "project" && data.projectSourcePath) {
				if (seenProjectPaths.has(data.projectSourcePath)) continue;
				seenProjectPaths.add(data.projectSourcePath);
			}
			deduped.push(data);
		}

		deduped.sort((a, b) => {
			const byName = a.templateName.localeCompare(b.templateName);
			if (byName !== 0) return byName;
			if (a.kind === b.kind) return 0;
			return a.kind === 'template' ? -1 : 1;
		});
		return deduped;
	}

	groupTemplateData(templateDataList: TemplateData[]): TemplateGroupResult {
		const groupBy = this.getQuickStartGroupBy();
		const grouped = new Map<string, TemplateData[]>();
		const groupLabels = new Map<string, string>();

		for (const data of templateDataList) {
			const groupKey = this.quickStartGroupKey(data, groupBy);
			if (!grouped.has(groupKey)) {
				grouped.set(groupKey, []);
				groupLabels.set(groupKey, this.quickStartGroupLabel(data, groupBy));
			}
			grouped.get(groupKey)!.push(data);
		}

		const sortedProjects = Array.from(grouped.keys()).sort((a, b) => {
			const labelA = groupLabels.get(a) ?? a;
			const labelB = groupLabels.get(b) ?? b;
			if (labelA === "No Project") return 1;
			if (labelB === "No Project") return -1;
			return labelA.localeCompare(labelB);
		});

		return { grouped, sortedProjects, groupLabels };
	}
}

function mountQuickStartFilterBar(
	container: HTMLElement,
	opts: {
		plugin: TimerModule;
		filterText: string;
		onFilterTextChange: (text: string) => void;
		onFilterInput?: () => void;
		onGroupByChange: () => void | Promise<void>;
		onRefreshContent: () => void | Promise<void>;
		/** Pop-out HUD: refresh control lives on the filter row. */
		showRefresh?: boolean;
		onRefreshTemplates?: () => void | Promise<void>;
	},
): HTMLInputElement {
	const bar = container.createDiv({cls: "fulcrum-timer-buttons-filter-bar"});

	const groupWrap = bar.createDiv({cls: "fulcrum-timer-buttons-group-by"});
	groupWrap.createSpan({cls: "fulcrum-timer-buttons-group-by-label", text: "Group by"});
	const groupSelect = groupWrap.createEl("select", {
		cls: "dropdown fulcrum-timer-buttons-group-by-select",
		attr: {"aria-label": "Group quick start by"},
	}) as HTMLSelectElement;
	for (const [value, label] of [
		["area", "Area"],
		["project", "Project"],
		["status", "Status"],
	] as const) {
		groupSelect.createEl("option", {value, text: label});
	}
	groupSelect.value = opts.plugin.getQuickStartGroupBy();
	groupSelect.onchange = () => {
		void (async () => {
			const next = groupSelect.value as QuickStartGroupBy;
			await opts.plugin.setQuickStartGroupBy(next);
			await opts.onGroupByChange();
			await opts.onRefreshContent();
		})();
	};

	const filterContainer = bar.createDiv({cls: "fulcrum-timer-buttons-filter"});
	const filterInput = filterContainer.createEl("input", {
		cls: "fulcrum-timer-buttons-filter-input",
		attr: {
			type: "text",
			placeholder: "Filter by name, project, or initials…",
			"aria-label": "Filter timers",
		},
	}) as HTMLInputElement;
	filterInput.value = opts.filterText;

	const clearBtn = filterContainer.createEl("button", {
		cls: "fulcrum-timer-buttons-filter-clear clickable-icon",
		attr: {"aria-label": "Clear filter"},
	});
	setIcon(clearBtn, "x");
	clearBtn.style.display = opts.filterText ? "flex" : "none";

	clearBtn.onclick = () => {
		opts.onFilterTextChange("");
		filterInput.value = "";
		clearBtn.style.display = "none";
		void opts.onRefreshContent();
	};

	filterInput.oninput = () => {
		opts.onFilterTextChange(filterInput.value);
		clearBtn.style.display = filterInput.value ? "flex" : "none";
		opts.onFilterInput?.();
	};

	if (opts.showRefresh && opts.onRefreshTemplates) {
		const refreshBtn = bar.createEl("button", {
			cls: "fulcrum-timer-buttons-refresh-btn clickable-icon",
			attr: {"aria-label": "Refresh template list"},
		});
		setIcon(refreshBtn, "refresh-cw");
		refreshBtn.onclick = () => {
			void opts.onRefreshTemplates?.();
		};
	}

	return filterInput;
}

/** One field: substring, word-prefix, or multi-token initials (e.g. "b t" → "Bolt Taxonomy"). */
function textMatchesQuickStartFilter(text: string, normalizedFilter: string): boolean {
	if (!normalizedFilter) return true;
	const normalizedName = text.toLowerCase();
	if (normalizedName.includes(normalizedFilter)) return true;
	const filterParts = normalizedFilter.split(/\s+/).filter(p => p.length > 0);
	if (filterParts.length > 1) {
		const words = text.split(/[\s\-_]+/).filter(w => w.length > 0);
		let wordIndex = 0;
		for (const part of filterParts) {
			let found = false;
			while (wordIndex < words.length) {
				if (words[wordIndex].toLowerCase().startsWith(part)) {
					found = true;
					wordIndex++;
					break;
				}
				wordIndex++;
			}
			if (!found) return false;
		}
		return true;
	}
	const words = text.split(/[\s\-_]+/).filter(w => w.length > 0);
	return words.some(word => word.toLowerCase().startsWith(normalizedFilter));
}

function matchesQuickStartFilter(data: TemplateData, filter: string): boolean {
	if (!filter.trim()) return true;
	const f = filter.toLowerCase().trim();
	if (textMatchesQuickStartFilter(data.templateName, f)) return true;
	if (data.project && textMatchesQuickStartFilter(data.project, f)) return true;
	if (data.groupValue && textMatchesQuickStartFilter(data.groupValue, f)) return true;
	if (data.area && textMatchesQuickStartFilter(data.area, f)) return true;
	if (data.timerDescription && textMatchesQuickStartFilter(data.timerDescription, f)) return true;
	return false;
}

function noteButtonPeriodShortLabel(period: TimerSettings["noteButtonTimePeriod"]): string {
	switch (period) {
		case 'today':
			return 'Today';
		case 'thisWeek':
			return 'This week';
		case 'thisMonth':
			return 'This month';
		case 'lastWeek':
			return 'Last week';
		case 'lastMonth':
			return 'Last month';
		default:
			return 'Today';
	}
}

function quickStartDurationFromMaps(plugin: TimerModule, data: TemplateData, maps: QuickStartDurationMaps): number {
	const mode = data.kind === 'project' ? 'project' : plugin.settings.noteButtonDurationType;
	if (mode === 'project') {
		if (!data.project) return 0;
		return maps.byProject.get(data.project) ?? 0;
	}
	return maps.byNoteBase.get(data.templateName) ?? 0;
}

function appendQuickStartButton(
	container: HTMLElement,
	plugin: TimerModule,
	data: TemplateData,
	durationMaps: QuickStartDurationMaps,
	onNoteCreated?: () => void
) {
	const button = container.createEl('button', {
		cls: 'fulcrum-timer-button fulcrum-timer-button--timery',
		attr: {
			type: 'button',
			'aria-label': `Start timer: ${data.timerDescription ?? data.templateName}`
		}
	}) as HTMLElement;

	const accent = data.projectColor || "";
	if (accent) {
		plugin.applyProjectAccent(button, accent);
	}

	const playWrap = button.createSpan({ cls: 'fulcrum-timer-button-play', attr: { 'aria-hidden': 'true' } });
	setIcon(playWrap, 'play');

	const body = button.createDiv({ cls: "fulcrum-timer-button-body" });
	const topRow = body.createDiv({ cls: "fulcrum-timer-button-top" });

	const titleBlock = topRow.createDiv({ cls: "fulcrum-timer-button-title-block" });
	const projectLabel =
		plugin.displayQuickStartLabel(data.project) ||
		plugin.displayQuickStartLabel(data.templateName);
	const projectEl = titleBlock.createSpan({ cls: "fulcrum-timer-button-project-name" });
	projectEl.textContent = projectLabel;

	const meta = topRow.createDiv({ cls: "fulcrum-timer-button-meta" });
	meta.createSpan({
		cls: "fulcrum-timer-button-period",
		text: noteButtonPeriodShortLabel(plugin.settings.noteButtonTimePeriod),
	});
	// Timery cards always show time for the configured period (bypasses “show on inline buttons” setting).
	try {
		const duration = quickStartDurationFromMaps(plugin, data, durationMaps);
		const durationText = plugin.formatTimeForButton(Math.max(0, duration));
		meta.createSpan({ cls: "fulcrum-timer-button-meta-sep", text: "·" });
		meta.createSpan({ cls: "fulcrum-timer-button-duration", text: durationText });
	} catch (error) {
		console.error("Error calculating duration for Quick Start button:", error);
	}

	const desc = body.createDiv({ cls: "fulcrum-timer-button-desc" });
	const areaLabel = plugin.displayQuickStartLabel(data.area);
	const entryLabel =
		data.timerDescription && !plugin.isQuickStartPlaceholder(data.timerDescription)
			? data.timerDescription.trim()
			: "";
	if (data.kind === "template") {
		desc.textContent = entryLabel || areaLabel || data.templateName;
	} else {
		desc.textContent = areaLabel || entryLabel;
	}

	button.onclick = async () => {
		await plugin.createNoteFromQuickStart(data, onNoteCreated);
	};
}

async function renderTemplateGroups(container: HTMLElement, plugin: TimerModule, groupResult: TemplateGroupResult, onNoteCreated?: () => void) {
	const durationMaps = await plugin.computeQuickStartDurationMaps();
	for (const projectKey of groupResult.sortedProjects) {
		const projectTemplates = groupResult.grouped.get(projectKey)!;
		const details = container.createEl('details', { cls: 'fulcrum-timer-buttons-project-section' });
		details.open = true;
		const summary = details.createEl("summary", { cls: "fulcrum-timer-buttons-project-header" });
		const displayGroup =
			groupResult.groupLabels.get(projectKey) ||
			plugin.displayQuickStartLabel(projectKey) ||
			projectKey;
		const header = summary.createDiv({ cls: "fulcrum-timer-group-header" });
		const title = header.createDiv({
			text: displayGroup,
			cls: "fulcrum-timer-group-title",
		});

		if (projectKey !== "No Project" && projectKey !== "no-project") {
			const sectionColor =
				(await plugin.getProjectColor(displayGroup)) ?? projectTemplates[0].projectColor;
			if (sectionColor) {
				plugin.applyProjectAccent(header, sectionColor);
			}
		}

		const buttonsGrid = details.createDiv({ cls: 'fulcrum-timer-buttons-grid' });
		for (const data of projectTemplates) {
			appendQuickStartButton(buttonsGrid, plugin, data, durationMaps, onNoteCreated);
		}
	}
}

abstract class TimerEmbedPanel {
	plugin: TimerModule;
	embedContainer: HTMLElement | null = null;

	constructor(plugin: TimerModule) {
		this.plugin = plugin;
	}

	get app(): App {
		return this.plugin.app;
	}

	protected panelEl(): HTMLElement {
		if (!this.embedContainer) {
			throw new Error("Fulcrum timer panel is not mounted");
		}
		return this.embedContainer;
	}
}

class TimerActivityView extends TimerEmbedPanel {
	refreshInterval: number | null = null;
	timeDisplays: Map<string, HTMLElement> = new Map(); // Map of entry ID to time display element
	showTodayEntries: boolean = true; // Toggle for showing/hiding individual entries
	refreshCounter: number = 0; // Counter for periodic full refreshes
	showEntriesList: boolean = true; // Toggle for showing/hiding the entries list section
	showChart: boolean = true; // Toggle for showing/hiding the chart section
	private activeTimersPanel: ActiveTimersPanel | null = null;

	async render() {
		const container = this.panelEl();
		this.activeTimersPanel?.unmount();
		this.activeTimersPanel = null;
		container.empty();
		this.timeDisplays.clear();
		
		// Header with title and toggle buttons
		const header = container.createDiv({ cls: 'fulcrum-timer-sidebar-header' });
		header.createEl('h4', { text: 'Activity' });
		
		const headerButtons = header.createDiv({ cls: 'fulcrum-timer-sidebar-header-buttons' });
		
		// List toggle button
		const listBtn = headerButtons.createEl('button', { 
			cls: `fulcrum-timer-sidebar-toggle-view-btn clickable-icon ${this.showEntriesList ? 'active' : ''}`,
			attr: { 'aria-label': 'Toggle entries list' }
		});
		setIcon(listBtn, 'list');
		listBtn.onclick = () => {
			this.showEntriesList = !this.showEntriesList;
			this.render();
		};
		
		// Chart toggle button
		const chartBtn = headerButtons.createEl('button', { 
			cls: `fulcrum-timer-sidebar-toggle-view-btn clickable-icon ${this.showChart ? 'active' : ''}`,
			attr: { 'aria-label': 'Toggle chart' }
		});
		setIcon(chartBtn, 'pie-chart');
		chartBtn.onclick = () => {
			this.showChart = !this.showChart;
			this.render();
		};
		
		// Refresh button
		const refreshBtn = headerButtons.createEl('button', { 
			cls: 'fulcrum-timer-sidebar-refresh-btn clickable-icon',
			attr: { 'aria-label': 'Refresh' }
		});
		setIcon(refreshBtn, 'refresh-cw');
		refreshBtn.onclick = async () => {
			// Force reload of all entries in view
			this.plugin.timeData.clear();
			await this.render();
		};

		const addBtn = headerButtons.createEl('button', {
			cls: 'fulcrum-timer-sidebar-add-btn clickable-icon',
			attr: { 'aria-label': 'Start a new timer' }
		});
		setIcon(addBtn, 'plus');
		addBtn.onclick = () => {
			new TimerQuickStartModal(this.app, this.plugin).open();
		};

		const activeHost = container.createDiv({ cls: "fulcrum-timer-activity-active-host" });
		this.activeTimersPanel = new ActiveTimersPanel(this.plugin);
		await this.activeTimersPanel.render(activeHost, { showHeader: false });

		// Get today's entries and group by note (only if entries list is visible)
		if (this.showEntriesList) {
			const today = new Date();
			today.setHours(0, 0, 0, 0);
			const todayStart = today.getTime();
		
		const todayEntries: Array<{ filePath: string; entry: TimeEntry; startTime: number }> = [];
		
		// First, get entries from memory
		this.plugin.timeData.forEach((pageData, filePath) => {
			pageData.entries.forEach(entry => {
				if (entry.startTime && entry.startTime >= todayStart && entry.endTime) {
					todayEntries.push({ filePath, entry, startTime: entry.startTime });
				}
			});
		});
		
		// Also check all files using cache for fast access
		const markdownFiles = this.app.vault.getMarkdownFiles();
		
		for (const file of markdownFiles) {
			const filePath = file.path;
			
			// Skip excluded folders
			if (this.plugin.isFileExcluded(filePath)) {
				continue;
			}
			
			// Skip if already checked in memory
			if (this.plugin.timeData.has(filePath)) {
				continue;
			}
			
			// Use cached data or load if needed
			const { entries: fileEntries } = await this.plugin.getCachedOrLoadEntries(filePath);
			
			for (const entry of fileEntries) {
				if (entry.startTime && entry.startTime >= todayStart && entry.endTime) {
					todayEntries.push({ filePath, entry, startTime: entry.startTime });
				}
			}
		}
		
		// Group entries by filePath
		const entriesByNote = new Map<string, Array<{ entry: TimeEntry; startTime: number }>>();
		todayEntries.forEach(({ filePath, entry, startTime }) => {
			if (!entriesByNote.has(filePath)) {
				entriesByNote.set(filePath, []);
			}
			entriesByNote.get(filePath)!.push({ entry, startTime });
		});
		
		// Sort entries within each note (newest to oldest)
		entriesByNote.forEach((entries) => {
			entries.sort((a, b) => b.startTime - a.startTime);
		});
		
		// Convert to array and sort by newest entry per note
		const noteGroups = Array.from(entriesByNote.entries()).map(([filePath, entries]) => {
			const totalTime = entries.reduce((sum, { entry }) => sum + entry.duration, 0);
			const newestStartTime = Math.max(...entries.map(e => e.startTime));
			return { filePath, entries, totalTime, newestStartTime };
		});
		
		// Sort notes by newest entry (newest to oldest)
		noteGroups.sort((a, b) => b.newestStartTime - a.newestStartTime);
		
		// Display today's entries grouped by note
		if (noteGroups.length > 0) {
			// Section header with toggle button
			const sectionHeader = container.createDiv({ cls: 'fulcrum-timer-sidebar-section-header' });
			sectionHeader.createDiv({ text: "Today's Entries", cls: 'fulcrum-timer-sidebar-section-title' });
			
			const toggleBtn = sectionHeader.createEl('button', {
				cls: 'fulcrum-timer-sidebar-toggle-btn clickable-icon',
				attr: { 'aria-label': this.showTodayEntries ? 'Hide entries' : 'Show entries' }
			});
			setIcon(toggleBtn, this.showTodayEntries ? 'chevron-down' : 'chevron-right');
			toggleBtn.onclick = () => {
				this.showTodayEntries = !this.showTodayEntries;
				this.render();
			};
			
			const todayList = container.createEl('ul', { cls: 'fulcrum-timer-sidebar-list' });
			
			for (const { filePath, entries, totalTime } of noteGroups) {
				const item = todayList.createEl('li', { cls: 'fulcrum-timer-sidebar-note-group' });
				
				// Top line container - note name and total time
				const topLine = item.createDiv({ cls: 'fulcrum-timer-sidebar-top-line' });
				
			// Get file name without extension
			const file = this.app.vault.getAbstractFileByPath(filePath);
			let fileName = file && file instanceof TFile ? file.basename : filePath.split('/').pop()?.replace('.md', '') || filePath;
			
			// Hide timestamps if setting is enabled
			if (this.plugin.settings.hideTimestampsInViews) {
				fileName = this.plugin.removeTimestampFromFileName(fileName);
			}
			
			// Create link to the note (without brackets)
			const link = topLine.createEl('a', { 
				text: fileName,
				cls: 'internal-link',
				href: filePath
			});
				
				// Add click handler to open the note
				link.onclick = (e) => {
					e.preventDefault();
					const file = this.app.vault.getAbstractFileByPath(filePath);
					if (file && file instanceof TFile) {
						this.app.workspace.openLinkText(filePath, '', false);
					}
				};
				
				// Total time tracked on the right
				const timeText = this.plugin.formatTimeAsHHMMSS(totalTime);
				topLine.createSpan({ text: timeText, cls: 'fulcrum-timer-sidebar-time' });
				
				// Get project from frontmatter
				const project = await this.plugin.getProjectFromFrontmatter(filePath);
				
				// Second line: project (if available)
				if (project) {
					const secondLine = item.createDiv({ cls: 'fulcrum-timer-sidebar-second-line' });
					secondLine.createSpan({ text: project, cls: 'fulcrum-timer-sidebar-project' });
				}
				
				// List individual entries below (only if toggled on)
				if (this.showTodayEntries) {
					const entriesList = item.createDiv({ cls: 'fulcrum-timer-sidebar-entries-list' });
					entries.forEach(({ entry }) => {
						const entryLine = entriesList.createDiv({ cls: 'fulcrum-timer-sidebar-entry-line' });
						const entryTime = this.plugin.formatTimeAsHHMMSS(entry.duration);
						entryLine.createSpan({ text: entry.label, cls: 'fulcrum-timer-sidebar-entry-label' });
						entryLine.createSpan({ text: entryTime, cls: 'fulcrum-timer-sidebar-entry-time' });
					});
				}
			}
		}
		}

		// Add pie chart section at the bottom (only if chart is visible)
		if (this.showChart) {
			const today = new Date();
			today.setHours(0, 0, 0, 0);
			const todayStart = today.getTime();
			await this.renderPieChart(container as HTMLElement, todayStart);
		}

		// Set up refresh interval - always run to detect new timers
		// Clear any existing interval first
		if (this.refreshInterval) {
			clearInterval(this.refreshInterval);
		}
		
		this.refreshInterval = window.setInterval(() => {
			this.updateTimers().catch(err => console.error('Error updating timers:', err));
		}, 2500);
	}

	async updateTimers() {
		// Increment refresh counter
		this.refreshCounter++;
		
		// Periodic full refresh for metadata drift (~2.5 min at 2.5s interval)
		if (this.refreshCounter >= 60) {
			this.refreshCounter = 0;
			// Clear cache for files that have active entries to reload fresh metadata
			this.plugin.timeData.forEach((_pageData, filePath) => {
				this.plugin.invalidateCacheForFile(filePath);
			});
			await this.render();
			return;
		}

		// Active timer rows tick independently via ActiveTimersPanel
		if (this.showChart && this.refreshCounter % 5 === 0) {
			// Update pie chart every 5 seconds without full refresh
			const today = new Date();
			today.setHours(0, 0, 0, 0);
			const todayStart = today.getTime();
			const chartContainer = this.embedContainer?.querySelector('.fulcrum-timer-pie-chart-container');
			if (chartContainer) {
				// Only update if chart exists - don't re-render everything
				// Chart updates are handled internally by the chart library if needed
			}
		}
	}

	async renderPieChart(container: HTMLElement, todayStart: number) {
		// Calculate total time and project breakdown for today
		const projectTimes = new Map<string, number>();
		let totalTimeToday = 0;

		// Get all entries from today (including active timers)
		// First check entries already loaded in memory
		for (const [filePath, pageData] of this.plugin.timeData) {
			for (const entry of pageData.entries) {
				if (entry.startTime && entry.startTime >= todayStart) {
					let entryDuration = 0;
					if (entry.endTime !== null) {
						entryDuration = entry.duration;
					} else if (entry.startTime !== null) {
						// Active timer - include current elapsed time
						entryDuration = entry.duration + (Date.now() - entry.startTime);
					}

					if (entryDuration > 0) {
						totalTimeToday += entryDuration;
						
						// Get project for this entry
						const project = await this.plugin.getProjectFromFrontmatter(filePath);
						const projectName = project || 'No Project';
						
						const currentTime = projectTimes.get(projectName) || 0;
						projectTimes.set(projectName, currentTime + entryDuration);
					}
				}
			}
		}

		// Also check all files using cache for fast access
		const markdownFiles = this.app.vault.getMarkdownFiles();
		
		for (const file of markdownFiles) {
			const filePath = file.path;
			
			// Skip excluded folders
			if (this.plugin.isFileExcluded(filePath)) {
				continue;
			}
			
			// Skip if already checked in memory
			if (this.plugin.timeData.has(filePath)) {
				continue;
			}
			
			// Use cached data or load if needed
			const { entries: fileEntries, project } = await this.plugin.getCachedOrLoadEntries(filePath);
			
			for (const entry of fileEntries) {
				if (entry.startTime && entry.startTime >= todayStart) {
					let entryDuration = 0;
					if (entry.endTime !== null) {
						entryDuration = entry.duration;
					} else if (entry.startTime !== null) {
						// Active timer - include current elapsed time
						entryDuration = entry.duration + (Date.now() - entry.startTime);
					}

					if (entryDuration > 0) {
						totalTimeToday += entryDuration;
						const projectName = project || 'No Project';
						const currentTime = projectTimes.get(projectName) || 0;
						projectTimes.set(projectName, currentTime + entryDuration);
					}
				}
			}
		}

		// Only show chart if there's time tracked today
		if (totalTimeToday === 0) {
			return;
		}

		// Create section container
		const chartSection = container.createDiv({ cls: 'fulcrum-timer-sidebar-chart-section' });
		chartSection.createDiv({ text: "Today's Summary", cls: 'fulcrum-timer-sidebar-section-title' });

		// Display total time in bigger text
		const totalTimeDiv = chartSection.createDiv({ cls: 'fulcrum-timer-sidebar-total-time' });
		totalTimeDiv.setText(this.plugin.formatTimeAsHHMMSS(totalTimeToday));

		// Create pie chart container
		const chartContainer = chartSection.createDiv({ cls: 'fulcrum-timer-sidebar-chart-container' });
		
		// Create SVG for pie chart
		const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		svg.setAttribute('class', 'fulcrum-timer-sidebar-pie-chart');
		svg.setAttribute('width', '200');
		svg.setAttribute('height', '200');
		svg.setAttribute('viewBox', '0 0 200 200');
		chartContainer.appendChild(svg);

		// Generate colors for projects (use project colors if available)
		const defaultColors = [
			'#4A90E2', '#50C878', '#FF6B6B', '#FFD93D', 
			'#9B59B6', '#E67E22', '#1ABC9C', '#E74C3C',
			'#3498DB', '#2ECC71', '#F39C12', '#16A085'
		];

		// Convert map to array and sort by time (descending)
		const projectData = await Promise.all(
			Array.from(projectTimes.entries())
				.sort((a, b) => b[1] - a[1])
				.map(async ([name, time], index) => {
					const projectColor = await this.plugin.getProjectColor(name);
					return {
						name,
						time,
						color: projectColor || defaultColors[index % defaultColors.length]
					};
				})
		);

		// Draw pie chart
		let currentAngle = -Math.PI / 2; // Start at top
		const centerX = 100;
		const centerY = 100;
		const radius = 80;

		projectData.forEach(({ name, time, color }) => {
			const percentage = time / totalTimeToday;
			const angle = percentage * 2 * Math.PI;

			// Create path for this slice
			const startAngle = currentAngle;
			const endAngle = currentAngle + angle;

			const x1 = centerX + radius * Math.cos(startAngle);
			const y1 = centerY + radius * Math.sin(startAngle);
			const x2 = centerX + radius * Math.cos(endAngle);
			const y2 = centerY + radius * Math.sin(endAngle);

			const largeArc = angle > Math.PI ? 1 : 0;

			const pathData = [
				`M ${centerX} ${centerY}`,
				`L ${x1} ${y1}`,
				`A ${radius} ${radius} 0 ${largeArc} 1 ${x2} ${y2}`,
				'Z'
			].join(' ');

			const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
			path.setAttribute('d', pathData);
			path.setAttribute('fill', color);
			path.setAttribute('stroke', 'var(--background-primary)');
			path.setAttribute('stroke-width', '2');
			svg.appendChild(path);

			currentAngle += angle;
		});

		// Create legend with labels
		const legend = chartSection.createDiv({ cls: 'fulcrum-timer-sidebar-chart-legend' });
		
		projectData.forEach(({ name, time, color }) => {
			const legendItem = legend.createDiv({ cls: 'fulcrum-timer-sidebar-legend-item' });
			
			// Color indicator
			const colorBox = legendItem.createDiv({ cls: 'fulcrum-timer-sidebar-legend-color' });
			colorBox.style.backgroundColor = color;
			
			// Project name and time
			const label = legendItem.createDiv({ cls: 'fulcrum-timer-sidebar-legend-label' });
			const nameSpan = label.createSpan({ text: name });
			nameSpan.style.color = color; // Color the project name
			const timeSpan = label.createSpan({ 
				text: this.plugin.formatTimeAsHHMMSS(time),
				cls: 'fulcrum-timer-sidebar-legend-time'
			});
		});
	}

	async refresh() {
		// Full refresh - rebuild everything (called from external code)
		await this.render();
	}

	unmount(): void {
		this.activeTimersPanel?.unmount();
		this.activeTimersPanel = null;
		if (this.refreshInterval) {
			clearInterval(this.refreshInterval);
			this.refreshInterval = null;
		}
	}
}

class TimerQuickStartModal extends Modal {
	plugin: TimerModule;
	templateListCache: TemplateData[] = [];
	filterText: string = '';
	contentContainer: HTMLElement | null = null;
	countStatEl: HTMLElement | null = null;
	filterDebounceHandle: number | null = null;
	private contentRenderSeq = 0;

	constructor(app: App, plugin: TimerModule) {
		super(app);
		this.plugin = plugin;
	}

	async onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		this.filterText = '';
		this.contentContainer = null;
		this.countStatEl = null;
		if (this.filterDebounceHandle !== null) {
			window.clearTimeout(this.filterDebounceHandle);
			this.filterDebounceHandle = null;
		}

		contentEl.addClass('fulcrum-timer-quick-start-modal');
		contentEl.createEl('h2', { text: 'Quick Start' });

		try {
			this.templateListCache = await this.plugin.getTemplateDataList();
			if (this.templateListCache.length === 0) {
				contentEl.createEl('p', {
					text: 'No Quick Start items: add templates under your templates folder and/or set a default project folder in Lapse settings.',
					cls: 'mod-warning'
				});
				return;
			}

			const filterHost = contentEl.createDiv({ cls: "fulcrum-timer-buttons-filter-bar-host" });
			let filterDebounce: number | null = null;
			const scheduleModalRefresh = () => {
				if (filterDebounce !== null) window.clearTimeout(filterDebounce);
				filterDebounce = window.setTimeout(() => {
					filterDebounce = null;
					void this.renderModalContent();
				}, 120);
			};

			const filterInput = mountQuickStartFilterBar(filterHost, {
				plugin: this.plugin,
				filterText: this.filterText,
				onFilterTextChange: (text) => {
					this.filterText = text;
				},
				onFilterInput: scheduleModalRefresh,
				onGroupByChange: async () => {
					this.templateListCache = await this.plugin.getTemplateDataList();
				},
				onRefreshContent: () => this.renderModalContent(),
			});

			filterInput.onkeydown = (e) => {
				if (e.key === "Escape" && this.filterText.trim()) {
					e.preventDefault();
					e.stopPropagation();
					this.filterText = "";
					filterInput.value = "";
					const clearBtn = filterHost.querySelector(
						".fulcrum-timer-buttons-filter-clear",
					) as HTMLButtonElement | null;
					if (clearBtn) clearBtn.style.display = "none";
					if (filterDebounce !== null) {
						window.clearTimeout(filterDebounce);
						filterDebounce = null;
					}
					void this.renderModalContent();
				}
			};

			this.countStatEl = contentEl.createDiv({ cls: "fulcrum-timer-buttons-count" });
			this.contentContainer = contentEl.createDiv({ cls: 'fulcrum-timer-buttons-content' });
			await this.renderModalContent();

			window.requestAnimationFrame(() => filterInput.focus());
		} catch (error) {
			console.error('Error rendering Quick Start modal:', error);
			contentEl.createEl('p', { text: 'Unable to load templates', cls: 'mod-warning' });
		}
	}

	async renderModalContent() {
		if (!this.contentContainer || !this.countStatEl) return;
		const seq = ++this.contentRenderSeq;
		const container = this.contentContainer;
		const countStatEl = this.countStatEl;
		container.empty();

		const total = this.templateListCache.length;
		const areaScoped = this.plugin.filterTemplateDataByAreaFocus(this.templateListCache);
		const filtered = areaScoped.filter((d) => matchesQuickStartFilter(d, this.filterText));

		if (seq !== this.contentRenderSeq) return;

		const visible = filtered.length;
		if (this.filterText.trim() || areaScoped.length < total) {
			countStatEl.textContent =
				visible === total
					? `${total} timer${total === 1 ? "" : "s"}`
					: `Showing ${visible} of ${total} timers`;
		} else {
			countStatEl.textContent = `${total} timer${total === 1 ? "" : "s"}`;
		}

		if (filtered.length === 0) {
			container.createEl("p", {
				text: "No timers match your filters.",
				cls: "fulcrum-timer-buttons-empty",
			});
			return;
		}

		const groupResult = this.plugin.groupTemplateData(filtered);
		await renderTemplateGroups(container, this.plugin, groupResult, () => this.close());
		if (seq !== this.contentRenderSeq) return;
	}

	onClose() {
		if (this.filterDebounceHandle !== null) {
			window.clearTimeout(this.filterDebounceHandle);
			this.filterDebounceHandle = null;
		}
		this.contentEl.empty();
	}
}

class TimerEntryGridView extends TimerEmbedPanel {

	async render() {
		const container = this.panelEl();
		container.empty();
		container.addClass('fulcrum-timer-grid-view');

		const header = container.createDiv({ cls: 'fulcrum-timer-grid-header' });
		header.createEl('h2', { text: 'Entry Grid' });

		const headerButtons = header.createDiv({ cls: 'fulcrum-timer-grid-header-buttons' });
		const refreshBtn = headerButtons.createEl('button', {
			cls: 'fulcrum-timer-grid-refresh-btn clickable-icon',
			attr: { 'aria-label': 'Refresh grid' }
		});
		setIcon(refreshBtn, 'refresh-cw');
		refreshBtn.onclick = async () => {
			await this.render();
		};

		const groups = await this.plugin.getTrackedNotesWithEntries();
		if (groups.length === 0) {
			container.createEl('p', {
				text: 'No tracked Lapse entries found.',
				cls: 'fulcrum-timer-grid-empty'
			});
			return;
		}

		for (const { file, entries } of groups) {
			const noteSection = container.createDiv({ cls: 'fulcrum-timer-grid-note-section' });
			const noteHeader = noteSection.createDiv({ cls: 'fulcrum-timer-grid-note-header' });
			const title = noteHeader.createEl('a', {
				text: file.basename,
				href: file.path,
				cls: 'internal-link'
			});
			title.onclick = (event) => {
				event.preventDefault();
				this.app.workspace.openLinkText(file.path, '', false);
			};
			noteHeader.createSpan({
				text: `${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}`,
				cls: 'fulcrum-timer-grid-note-count'
			});

			const table = noteSection.createDiv({ cls: 'fulcrum-timer-grid-table' });
			const headerRow = table.createDiv({ cls: 'fulcrum-timer-grid-entry-row fulcrum-timer-grid-entry-header' });
			['Label', 'Start', 'End', 'Tags'].forEach(text => {
				headerRow.createDiv({ text, cls: 'fulcrum-timer-grid-entry-cell fulcrum-timer-grid-entry-cell-header' });
			});

			const sortedEntries = [...entries].sort((a, b) => {
				const aStart = a.startTime ?? 0;
				const bStart = b.startTime ?? 0;
				return bStart - aStart;
			});
			let rowIndex = 0;
			for (const entry of sortedEntries) {
				const row = table.createDiv({ cls: 'fulcrum-timer-grid-entry-row' });
				row.addClass(rowIndex % 2 === 0 ? 'fulcrum-timer-grid-row-even' : 'fulcrum-timer-grid-row-odd');
				rowIndex++;
				const labelCell = row.createDiv({ cls: 'fulcrum-timer-grid-entry-cell' });
				const labelInput = labelCell.createEl('input', {
					type: 'text',
					value: entry.label,
					cls: 'fulcrum-timer-grid-input'
				}) as HTMLInputElement;

				const startCell = row.createDiv({ cls: 'fulcrum-timer-grid-entry-cell' });
				const startInput = startCell.createEl('input', {
					type: 'datetime-local',
					value: this.plugin.formatForDatetimeLocal(entry.startTime),
					cls: 'fulcrum-timer-grid-input',
					attr: { step: '1' }
				}) as HTMLInputElement;

				const endCell = row.createDiv({ cls: 'fulcrum-timer-grid-entry-cell' });
				const endInput = endCell.createEl('input', {
					type: 'datetime-local',
					value: this.plugin.formatForDatetimeLocal(entry.endTime),
					cls: 'fulcrum-timer-grid-input',
					attr: { step: '1' }
				}) as HTMLInputElement;

				const tagsCell = row.createDiv({ cls: 'fulcrum-timer-grid-entry-cell' });
				const tagsInput = tagsCell.createEl('input', {
					type: 'text',
					value: (entry.tags || []).join(', '),
					cls: 'fulcrum-timer-grid-input',
					attr: { placeholder: 'tag1, tag2' }
				}) as HTMLInputElement;

				let isSaving = false;
				const commitChanges = async () => {
					if (isSaving) return;
					isSaving = true;
					try {
						entry.label = labelInput.value;
						entry.startTime = this.plugin.parseDatetimeLocal(startInput.value);
						entry.endTime = this.plugin.parseDatetimeLocal(endInput.value);

						if (entry.startTime !== null && entry.endTime !== null) {
							entry.duration = Math.max(0, entry.endTime - entry.startTime);
						}

						const parsedTags = tagsInput.value
							.split(',')
							.map(tag => tag.trim().replace(/^#/, ''))
							.filter(tag => tag.length > 0);
						entry.tags = parsedTags;

						await this.plugin.updateFrontmatter(file.path);
						const pageData = this.plugin.timeData.get(file.path);
						if (pageData) {
							pageData.totalTimeTracked = pageData.entries.reduce((sum, e) => sum + e.duration, 0);
						}
						this.plugin.invalidateCacheForFile(file.path);
					} finally {
						isSaving = false;
					}
				};

				const bindCommit = (input: HTMLInputElement, eventName: 'blur' | 'change') => {
					input.addEventListener(eventName, () => {
						void commitChanges();
					});
					input.addEventListener('keydown', (event) => {
						if (event.key === 'Enter') {
							event.preventDefault();
							input.blur();
						}
					});
				};

				bindCommit(labelInput, 'blur');
				bindCommit(tagsInput, 'blur');
				bindCommit(startInput, 'change');
				bindCommit(endInput, 'change');
			}
		}
	}
}

class TimerQuickStartView extends TimerEmbedPanel {
	/** Pop-out HUD: no page title; refresh on filter row. */
	compactChrome = false;
	filterText: string = '';
	contentContainer: HTMLElement | null = null;
	countStatEl: HTMLElement | null = null;
	/** Avoid re-reading every template file on each filter keystroke */
	templateListCache: TemplateData[] | null = null;
	filterDebounceHandle: number | null = null;
	filterInputEl: HTMLInputElement | null = null;
	private filterFocusApplied = false;
	private contentRenderSeq = 0;

	unmount(): void {
		if (this.filterDebounceHandle !== null) {
			window.clearTimeout(this.filterDebounceHandle);
			this.filterDebounceHandle = null;
		}
		this.filterFocusApplied = false;
	}

	/** Clears cached Quick Start list; used by the public integration API. */
	invalidateQuickStartDataCache(): void {
		this.templateListCache = null;
		if (this.contentContainer) {
			void this.renderContent();
		}
	}

	async render() {
		const container = this.panelEl();
		container.empty();
		container.addClass('fulcrum-timer-buttons-view');
		if (this.compactChrome) {
			container.addClass('fulcrum-timer-buttons-view--compact');
		}

		if (!this.compactChrome) {
			const header = container.createDiv({cls: 'fulcrum-timer-buttons-header'});
			header.createEl('h2', {text: 'Quick Start'});

			const headerButtons = header.createDiv({cls: 'fulcrum-timer-buttons-header-buttons'});
			const refreshBtn = headerButtons.createEl('button', {
				cls: 'fulcrum-timer-buttons-refresh-btn clickable-icon',
				attr: {'aria-label': 'Refresh template list'},
			});
			setIcon(refreshBtn, 'refresh-cw');
			refreshBtn.onclick = async () => {
				this.templateListCache = null;
				await this.renderContent();
			};
		}

		const filterContainer = container.createDiv({cls: "fulcrum-timer-buttons-filter-bar-host"});
		const scheduleContentRefresh = () => {
			if (this.filterDebounceHandle !== null) window.clearTimeout(this.filterDebounceHandle);
			this.filterDebounceHandle = window.setTimeout(() => {
				this.filterDebounceHandle = null;
				void this.renderContent();
			}, 120);
		};
		const refreshTemplates = async () => {
			this.templateListCache = null;
			await this.renderContent();
		};
		const filterInput = mountQuickStartFilterBar(filterContainer, {
			plugin: this.plugin,
			filterText: this.filterText,
			onFilterTextChange: (text) => {
				this.filterText = text;
			},
			onFilterInput: scheduleContentRefresh,
			onGroupByChange: () => {
				this.templateListCache = null;
			},
			onRefreshContent: () => this.renderContent(),
			showRefresh: this.compactChrome,
			onRefreshTemplates: refreshTemplates,
		});
		this.filterInputEl = filterInput;

		filterInput.onkeydown = (e) => {
			if (e.key === "Escape" && this.filterText.trim()) {
				e.preventDefault();
				this.filterText = "";
				filterInput.value = "";
				const clearBtn = filterContainer.querySelector(
					".fulcrum-timer-buttons-filter-clear",
				) as HTMLButtonElement | null;
				if (clearBtn) clearBtn.style.display = "none";
				if (this.filterDebounceHandle !== null) {
					window.clearTimeout(this.filterDebounceHandle);
					this.filterDebounceHandle = null;
				}
				void this.renderContent();
			}
		};

		this.countStatEl = container.createDiv({ cls: "fulcrum-timer-buttons-count" });
		this.contentContainer = container.createDiv({ cls: 'fulcrum-timer-buttons-content' });
		await this.renderContent();

		if (!this.compactChrome && !this.filterFocusApplied) {
			this.filterFocusApplied = true;
			window.requestAnimationFrame(() => this.filterInputEl?.focus());
		}
	}

	async renderContent() {
		if (!this.contentContainer || !this.countStatEl) return;
		const seq = ++this.contentRenderSeq;
		const container = this.contentContainer;
		const countStatEl = this.countStatEl;
		container.empty();

		if (this.templateListCache === null) {
			this.templateListCache = await this.plugin.getTemplateDataList();
		}
		if (seq !== this.contentRenderSeq) return;

		const templateDataList = this.templateListCache;

		if (templateDataList.length === 0) {
			countStatEl.textContent = "0 timers";
			container.createEl("p", {
				text: "No Quick Start items yet. Set the templates folder and/or default project folder in Fulcrum timer settings.",
				cls: "fulcrum-timer-buttons-empty",
			});
			return;
		}

		const areaScoped = this.plugin.filterTemplateDataByAreaFocus(templateDataList);
		const filteredTemplates = areaScoped.filter((data) =>
			matchesQuickStartFilter(data, this.filterText),
		);

		const total = templateDataList.length;
		const visible = filteredTemplates.length;
		if (this.filterText.trim() || areaScoped.length < total) {
			countStatEl.textContent =
				visible === total
					? `${total} timer${total === 1 ? "" : "s"}`
					: `Showing ${visible} of ${total} timers`;
		} else {
			countStatEl.textContent = `${total} timer${total === 1 ? "" : "s"}`;
		}

		if (filteredTemplates.length === 0) {
			container.createEl("p", {
				text: "No timers match your filters.",
				cls: "fulcrum-timer-buttons-empty",
			});
			return;
		}

		const groupResult = this.plugin.groupTemplateData(filteredTemplates);
		await renderTemplateGroups(container, this.plugin, groupResult);
		if (seq !== this.contentRenderSeq) return;
	}
}

class TimerButtonModal extends Modal {
	plugin: TimerModule;
	onChoose: (templateName: string) => void;

	constructor(app: App, plugin: TimerModule, onChoose: (templateName: string) => void) {
		super(app);
		this.plugin = plugin;
		this.onChoose = onChoose;
	}

	onOpen() {
		const { contentEl } = this;
		contentEl.empty();
		
		contentEl.createEl('h2', { text: 'Select template' });

		// Get all template files from the configured folder
		const templateFolder = this.plugin.settings.timerButtonTemplatesFolder;
		const files = this.app.vault.getMarkdownFiles();
		const templates = files.filter(file => file.path.startsWith(templateFolder + '/'));

		if (templates.length === 0) {
			contentEl.createEl('p', { 
				text: `No templates found in ${templateFolder}`,
				cls: 'mod-warning'
			});
			return;
		}

		// Create a list of template buttons
		const templateList = contentEl.createDiv({ cls: 'fulcrum-timer-template-list' });
		
		templates.forEach(template => {
			// Extract template name (remove folder path and .md extension)
			const templateName = template.basename;
			
			const button = templateList.createEl('button', {
				text: templateName,
				cls: 'fulcrum-timer-template-option'
			});
			
			button.onclick = () => {
				this.onChoose(templateName);
				this.close();
			};
		});
	}

	onClose() {
		const { contentEl } = this;
		contentEl.empty();
	}
}

class TimerSessionsView extends TimerEmbedPanel {
	dateFilter: 'today' | 'thisWeek' | 'thisMonth' | 'lastWeek' | 'lastMonth' | 'custom' = 'today';
	customStartDate: string = '';
	customEndDate: string = '';
	groupBy: 'note' | 'project' | 'date' | 'tag' = 'note';
	secondaryGroupBy: 'none' | 'note' | 'project' | 'tag' | 'date' = 'none';
	expandedGroups: Set<string> = new Set(); // Track which groups are expanded

	async render() {
		const container = this.panelEl();
		container.empty();

		// Header with inline controls
		const header = container.createDiv({ cls: 'fulcrum-timer-reports-header' });
		
		// Controls container - all inline
		const controlsContainer = header.createDiv({ cls: 'fulcrum-timer-reports-controls' });
		
		// Date filter dropdown
		const dateFilterSetting = controlsContainer.createDiv({ cls: 'fulcrum-timer-reports-groupby' });
		dateFilterSetting.createEl('label', { text: 'Period: ' });
		const dateFilterSelect = dateFilterSetting.createEl('select', { cls: 'fulcrum-timer-reports-select' });
		dateFilterSelect.createEl('option', { text: 'Today', value: 'today' });
		dateFilterSelect.createEl('option', { text: 'This Week', value: 'thisWeek' });
		dateFilterSelect.createEl('option', { text: 'This Month', value: 'thisMonth' });
		dateFilterSelect.createEl('option', { text: 'Last Week', value: 'lastWeek' });
		dateFilterSelect.createEl('option', { text: 'Last Month', value: 'lastMonth' });
		dateFilterSelect.createEl('option', { text: 'Choose...', value: 'custom' });
		dateFilterSelect.value = this.dateFilter;
		dateFilterSelect.onchange = async () => {
			this.dateFilter = dateFilterSelect.value as 'today' | 'thisWeek' | 'thisMonth' | 'lastWeek' | 'lastMonth' | 'custom';
			await this.render();
		};
		
		// Primary grouping
		const groupBySetting = controlsContainer.createDiv({ cls: 'fulcrum-timer-reports-groupby' });
		groupBySetting.createEl('label', { text: 'Group by: ' });
		const groupBySelect = groupBySetting.createEl('select', { cls: 'fulcrum-timer-reports-select' });
		groupBySelect.createEl('option', { text: 'Note', value: 'note' });
		groupBySelect.createEl('option', { text: 'Project', value: 'project' });
		groupBySelect.createEl('option', { text: 'Tag', value: 'tag' });
		groupBySelect.createEl('option', { text: 'Date', value: 'date' });
		groupBySelect.value = this.groupBy;
		groupBySelect.onchange = async () => {
			this.groupBy = groupBySelect.value as 'note' | 'project' | 'date' | 'tag';
			await this.render();
		};

		// Secondary grouping
		const secondaryGroupBySetting = controlsContainer.createDiv({ cls: 'fulcrum-timer-reports-groupby' });
		secondaryGroupBySetting.createEl('label', { text: 'Then by: ' });
		const secondaryGroupBySelect = secondaryGroupBySetting.createEl('select', { cls: 'fulcrum-timer-reports-select' });
		secondaryGroupBySelect.createEl('option', { text: 'None', value: 'none' });
		secondaryGroupBySelect.createEl('option', { text: 'Note', value: 'note' });
		secondaryGroupBySelect.createEl('option', { text: 'Project', value: 'project' });
		secondaryGroupBySelect.createEl('option', { text: 'Tag', value: 'tag' });
		secondaryGroupBySelect.createEl('option', { text: 'Date', value: 'date' });
		secondaryGroupBySelect.value = this.secondaryGroupBy;
		secondaryGroupBySelect.onchange = async () => {
			this.secondaryGroupBy = secondaryGroupBySelect.value as 'none' | 'note' | 'project' | 'tag' | 'date';
			await this.render();
		};

		// Custom date range picker (shown only when custom is selected)
		if (this.dateFilter === 'custom') {
			const customDateRow = container.createDiv({ cls: 'fulcrum-timer-reports-custom-date' });
			
			customDateRow.createEl('label', { text: 'Start: ' });
			const startDateInput = customDateRow.createEl('input', { 
				type: 'date',
				cls: 'fulcrum-timer-date-input'
			});
			startDateInput.value = this.customStartDate || new Date().toISOString().split('T')[0];
			
			customDateRow.createEl('label', { text: 'End: ' });
			const endDateInput = customDateRow.createEl('input', { 
				type: 'date',
				cls: 'fulcrum-timer-date-input'
			});
			endDateInput.value = this.customEndDate || new Date().toISOString().split('T')[0];
			
			const applyBtn = customDateRow.createEl('button', { 
				text: 'Apply',
				cls: 'fulcrum-timer-apply-btn'
			});
			applyBtn.onclick = async () => {
				this.customStartDate = startDateInput.value;
				this.customEndDate = endDateInput.value;
				await this.render();
			};
		}

		// Get data for the selected period
		const data = await this.getReportData();

		// Summary section
		const summary = container.createDiv({ cls: 'fulcrum-timer-reports-summary' });
		const totalTime = data.reduce((sum, item) => sum + item.totalTime, 0);
		summary.createEl('h3', { text: `Total: ${this.plugin.formatTimeAsHHMMSS(totalTime)}` });

		// Data table
		const tableContainer = container.createDiv({ cls: 'fulcrum-timer-reports-table-container' });
		const table = tableContainer.createEl('table', { cls: 'fulcrum-timer-reports-table' });
		
		const thead = table.createEl('thead');
		const headerRow = thead.createEl('tr');
		headerRow.createEl('th', { text: '' }); // Expand/collapse column
		headerRow.createEl('th', { text: this.getGroupByLabel() });
		headerRow.createEl('th', { text: 'Project' });
		headerRow.createEl('th', { text: 'Tags' });
		headerRow.createEl('th', { text: 'Time' });
		headerRow.createEl('th', { text: 'Entries' });

		const tbody = table.createEl('tbody');
		
		// Sort by time descending
		const sortedData = [...data].sort((a, b) => b.totalTime - a.totalTime);

		for (const item of sortedData) {
			// Primary group row
			const row = tbody.createEl('tr', { cls: 'fulcrum-timer-reports-group-row' });
			
			// Expand/collapse icon
			const expandCell = row.createEl('td', { cls: 'fulcrum-timer-reports-expand-cell' });
			const expandBtn = expandCell.createEl('span', { cls: 'fulcrum-timer-reports-expand-btn' });
			const groupId = `group-${item.group}`;
			const isExpanded = this.expandedGroups.has(groupId);
			setIcon(expandBtn, isExpanded ? 'chevron-down' : 'chevron-right');
			
			// Group name cell - make clickable for note/project grouping
			const groupNameCell = row.createEl('td', { cls: 'fulcrum-timer-reports-group-name' });
			if (this.groupBy === 'note' && item.entries.length > 0) {
				// Link to the note file
				const filePath = item.entries[0].filePath;
				const link = groupNameCell.createEl('a', { 
					text: item.group, 
					cls: 'internal-link',
					href: filePath
				});
				link.onclick = (e) => {
					e.preventDefault();
					e.stopPropagation();
					this.app.workspace.openLinkText(filePath, '', false);
				};
			} else if (this.groupBy === 'project') {
				// Try to link to the project file
				const projectFile = this.app.metadataCache.getFirstLinkpathDest(item.group, '');
				if (projectFile && projectFile instanceof TFile) {
					const projectColor = await this.plugin.getProjectColor(item.group);
					const link = groupNameCell.createEl('a', { 
						text: item.group, 
						cls: 'internal-link',
						href: projectFile.path
					});
					if (projectColor) {
						link.style.color = projectColor;
					}
					link.onclick = (e) => {
						e.preventDefault();
						e.stopPropagation();
						this.app.workspace.openLinkText(projectFile.path, '', false);
					};
				} else {
					const projectColor = await this.plugin.getProjectColor(item.group);
					const span = groupNameCell.createSpan({ text: item.group });
					if (projectColor) {
						span.style.color = projectColor;
					}
				}
			} else {
				groupNameCell.setText(item.group);
			}
			
			// Aggregate project/tags for group
			const projects = new Set(item.entries.map(e => e.project).filter(p => p));
			const allTags = new Set<string>();
			item.entries.forEach(e => e.entry.tags?.forEach(t => allTags.add(t)));
			
			const projectCell = row.createEl('td');
			if (projects.size > 0) {
				const projectArray = Array.from(projects).filter((p): p is string => p !== null);
				for (let i = 0; i < projectArray.length; i++) {
					const projectName = projectArray[i];
					const projectColor = await this.plugin.getProjectColor(projectName);
					const projectFile = this.app.metadataCache.getFirstLinkpathDest(projectName, '');
					
					if (projectFile && projectFile instanceof TFile) {
						const link = projectCell.createEl('a', { 
							text: projectName, 
							cls: 'internal-link',
							href: projectFile.path
						});
						if (projectColor) {
							link.style.color = projectColor;
						}
						link.onclick = (e) => {
							e.preventDefault();
							e.stopPropagation();
							this.app.workspace.openLinkText(projectFile.path, '', false);
						};
					} else {
						const projectSpan = projectCell.createSpan({ text: projectName });
						if (projectColor) {
							projectSpan.style.color = projectColor;
						}
					}
					if (i < projectArray.length - 1) {
						projectCell.createSpan({ text: ', ' });
					}
				}
			} else {
				projectCell.setText('-');
			}
			row.createEl('td', { text: allTags.size > 0 ? Array.from(allTags).map(t => `#${t}`).join(', ') : '-' });
			row.createEl('td', { text: this.plugin.formatTimeAsHHMMSS(item.totalTime) });
			row.createEl('td', { text: item.entryCount.toString() });

			// Click to expand/collapse
			row.style.cursor = 'pointer';
			row.onclick = () => {
				if (this.expandedGroups.has(groupId)) {
					this.expandedGroups.delete(groupId);
				} else {
					this.expandedGroups.add(groupId);
				}
				this.render();
			};

			// Show entries or subgroups if expanded
			if (isExpanded) {
				if (item.subGroups && item.subGroups.size > 0) {
					// Show secondary grouping
					for (const [subGroupName, subGroup] of item.subGroups) {
						const subRow = tbody.createEl('tr', { cls: 'fulcrum-timer-reports-subgroup-row' });
						subRow.createEl('td'); // Empty expand cell
						subRow.createEl('td', { text: `  ${subGroupName}`, cls: 'fulcrum-timer-reports-subgroup-name' });
						
						const subProjects = new Set(subGroup.entries.map(e => e.project).filter(p => p));
						const subTags = new Set<string>();
						subGroup.entries.forEach(e => e.entry.tags?.forEach(t => subTags.add(t)));
						
						const subProjectCell = subRow.createEl('td');
						if (subProjects.size > 0) {
							const subProjectArray = Array.from(subProjects).filter((p): p is string => p !== null);
							for (let i = 0; i < subProjectArray.length; i++) {
								const projectName = subProjectArray[i];
								const projectColor = await this.plugin.getProjectColor(projectName);
								const projectFile = this.app.metadataCache.getFirstLinkpathDest(projectName, '');
								
								if (projectFile && projectFile instanceof TFile) {
									const link = subProjectCell.createEl('a', { 
										text: projectName, 
										cls: 'internal-link',
										href: projectFile.path
									});
									if (projectColor) {
										link.style.color = projectColor;
									}
									link.onclick = (e) => {
										e.preventDefault();
										e.stopPropagation();
										this.app.workspace.openLinkText(projectFile.path, '', false);
									};
								} else {
									const projectSpan = subProjectCell.createSpan({ text: projectName });
									if (projectColor) {
										projectSpan.style.color = projectColor;
									}
								}
								if (i < subProjectArray.length - 1) {
									subProjectCell.createSpan({ text: ', ' });
								}
							}
						} else {
							subProjectCell.setText('-');
						}
						subRow.createEl('td', { text: subTags.size > 0 ? Array.from(subTags).map(t => `#${t}`).join(', ') : '-' });
						subRow.createEl('td', { text: this.plugin.formatTimeAsHHMMSS(subGroup.totalTime) });
						subRow.createEl('td', { text: subGroup.entryCount.toString() });
					}
				} else {
					// Show individual entries
					for (const { entry, noteName, project, filePath } of item.entries) {
						const entryRow = tbody.createEl('tr', { cls: 'fulcrum-timer-reports-entry-row' });
						entryRow.createEl('td'); // Empty expand cell
						entryRow.createEl('td', { text: `  ${entry.label}`, cls: 'fulcrum-timer-reports-entry-label' });
						const entryProjectCell = entryRow.createEl('td');
						if (project) {
							const projectColor = await this.plugin.getProjectColor(project);
							const projectFile = this.app.metadataCache.getFirstLinkpathDest(project, '');
							
							if (projectFile && projectFile instanceof TFile) {
								const link = entryProjectCell.createEl('a', { 
									text: project, 
									cls: 'internal-link',
									href: projectFile.path
								});
								if (projectColor) {
									link.style.color = projectColor;
								}
								link.onclick = (e) => {
									e.preventDefault();
									e.stopPropagation();
									this.app.workspace.openLinkText(projectFile.path, '', false);
								};
							} else {
								const projectSpan = entryProjectCell.createSpan({ text: project });
								if (projectColor) {
									projectSpan.style.color = projectColor;
								}
							}
						} else {
							entryProjectCell.setText('-');
						}
						entryRow.createEl('td', { text: entry.tags && entry.tags.length > 0 ? entry.tags.map(t => `#${t}`).join(', ') : '-' });
						
						const entryDuration = entry.endTime 
							? entry.duration 
							: entry.duration + (Date.now() - entry.startTime!);
						
						entryRow.createEl('td', { text: this.plugin.formatTimeAsHHMMSS(entryDuration) });
						
						// Note name as clickable link
						const noteNameCell = entryRow.createEl('td', { cls: 'fulcrum-timer-reports-note-name' });
						const noteLink = noteNameCell.createEl('a', { 
							text: noteName, 
							cls: 'internal-link',
							href: filePath
						});
						noteLink.onclick = (e) => {
							e.preventDefault();
							e.stopPropagation();
							this.app.workspace.openLinkText(filePath, '', false);
						};
					}
				}
			}
		}

		// Chart section
		if (data.length > 0) {
			const chartContainer = container.createDiv({ cls: 'fulcrum-timer-reports-chart-container' });
			await this.renderChart(chartContainer, data, totalTime);
		}
	}

	getGroupByLabel(): string {
		switch (this.groupBy) {
			case 'note': return 'Note';
			case 'project': return 'Project';
			case 'tag': return 'Tag';
			case 'date': return 'Date';
			default: return 'Group';
		}
	}

	getGroupKey(entry: TimeEntry, filePath: string, project: string | null, groupType: 'note' | 'project' | 'date' | 'tag' | 'none'): string {
		if (groupType === 'none') return 'All';
		
		if (groupType === 'note') {
			const file = this.app.vault.getAbstractFileByPath(filePath);
			let noteName = file && file instanceof TFile ? file.basename : filePath;
			// Hide timestamps if setting is enabled
			if (this.plugin.settings.hideTimestampsInViews) {
				noteName = this.plugin.removeTimestampFromFileName(noteName);
			}
			return noteName;
		} else if (groupType === 'project') {
			// Extract just the project name, not the full path
			if (project) {
				// If project contains a path separator, take the last part
				const parts = project.split('/');
				return parts[parts.length - 1];
			}
			return 'No Project';
		} else if (groupType === 'tag') {
			// Group by first tag, or "No Tag"
			if (entry.tags && entry.tags.length > 0) {
				return `#${entry.tags[0]}`;
			}
			return 'No Tag';
		} else { // date
			const date = new Date(entry.startTime!);
			return date.toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' });
		}
	}

	async getReportData(): Promise<Array<{ 
		group: string; 
		totalTime: number; 
		entryCount: number;
		entries: Array<{ 
			entry: TimeEntry; 
			filePath: string; 
			project: string | null;
			noteName: string;
		}>;
		subGroups?: Map<string, {
			totalTime: number;
			entryCount: number;
			entries: Array<{ 
				entry: TimeEntry; 
				filePath: string; 
				project: string | null;
				noteName: string;
			}>;
		}>;
	}>> {
		// Calculate date range based on date filter
		const now = new Date();
		let startDate: Date;
		let endDate: Date = new Date(now);

		if (this.dateFilter === 'today') {
			startDate = new Date(now);
			startDate.setHours(0, 0, 0, 0);
		} else if (this.dateFilter === 'thisWeek') {
			startDate = new Date(now);
			const dayOfWeek = startDate.getDay();
			const daysFromFirstDay = (dayOfWeek - this.plugin.settings.firstDayOfWeek + 7) % 7;
			startDate.setDate(startDate.getDate() - daysFromFirstDay);
			startDate.setHours(0, 0, 0, 0);
		} else if (this.dateFilter === 'thisMonth') {
			startDate = new Date(now.getFullYear(), now.getMonth(), 1);
			startDate.setHours(0, 0, 0, 0);
		} else if (this.dateFilter === 'lastWeek') {
			const firstDayOfWeek = this.plugin.settings.firstDayOfWeek;
			const today = new Date(now);
			const dayOfWeek = today.getDay();
			const daysFromFirstDay = (dayOfWeek - firstDayOfWeek + 7) % 7;
			// Go to start of this week, then back 7 days
			startDate = new Date(today);
			startDate.setDate(today.getDate() - daysFromFirstDay - 7);
			startDate.setHours(0, 0, 0, 0);
			// End date is 6 days later (end of last week)
			endDate = new Date(startDate);
			endDate.setDate(startDate.getDate() + 6);
			endDate.setHours(23, 59, 59, 999);
		} else if (this.dateFilter === 'lastMonth') {
			const lastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
			startDate = new Date(lastMonth);
			startDate.setHours(0, 0, 0, 0);
			// Last day of last month
			endDate = new Date(now.getFullYear(), now.getMonth(), 0);
			endDate.setHours(23, 59, 59, 999);
		} else { // custom
			if (this.customStartDate && this.customEndDate) {
				startDate = new Date(this.customStartDate);
				startDate.setHours(0, 0, 0, 0);
				endDate = new Date(this.customEndDate);
				endDate.setHours(23, 59, 59, 999);
			} else {
				// Default to today if no custom dates set
				startDate = new Date(now);
				startDate.setHours(0, 0, 0, 0);
			}
		}

		const startTime = startDate.getTime();
		const endTime = endDate.getTime();

		// Collect all entries in the date range using cache
		const entries: Array<{ filePath: string; entry: TimeEntry; project: string | null; noteName: string }> = [];

		// Check all markdown files
		const markdownFiles = this.app.vault.getMarkdownFiles();
		
		for (const file of markdownFiles) {
			const filePath = file.path;
			
			// Skip excluded folders
			if (this.plugin.isFileExcluded(filePath)) {
				continue;
			}
			
			// Use cached data or load if needed
			const { entries: fileEntries, project } = await this.plugin.getCachedOrLoadEntries(filePath);
			
			for (const entry of fileEntries) {
				if (entry.startTime && entry.startTime >= startTime && entry.startTime <= endTime) {
				// Only include completed entries or active timers
				if (entry.endTime || (entry.startTime && !entry.endTime)) {
					let noteName = file.basename;
					// Hide timestamps if setting is enabled
					if (this.plugin.settings.hideTimestampsInViews) {
						noteName = this.plugin.removeTimestampFromFileName(noteName);
					}
					entries.push({ filePath, entry, project, noteName });
				}
				}
			}
		}

		// Group entries hierarchically
		const grouped = new Map<string, { 
			totalTime: number; 
			entryCount: number;
			entries: Array<{ entry: TimeEntry; filePath: string; project: string | null; noteName: string }>;
			subGroups?: Map<string, {
				totalTime: number;
				entryCount: number;
				entries: Array<{ entry: TimeEntry; filePath: string; project: string | null; noteName: string }>;
			}>;
		}>();

		for (const { filePath, entry, project, noteName } of entries) {
			// Primary grouping
			const primaryKey = this.getGroupKey(entry, filePath, project, this.groupBy);

			if (!grouped.has(primaryKey)) {
				grouped.set(primaryKey, { 
					totalTime: 0, 
					entryCount: 0,
					entries: [],
					subGroups: this.secondaryGroupBy !== 'none' ? new Map() : undefined
				});
			}

			const entryDuration = entry.endTime 
				? entry.duration 
				: entry.duration + (Date.now() - entry.startTime!);

			const primaryGroup = grouped.get(primaryKey)!;
			primaryGroup.totalTime += entryDuration;
			primaryGroup.entryCount++;
			primaryGroup.entries.push({ entry, filePath, project, noteName });

			// Secondary grouping if enabled
			if (this.secondaryGroupBy !== 'none' && primaryGroup.subGroups) {
				const secondaryKey = this.getGroupKey(entry, filePath, project, this.secondaryGroupBy);
				
				if (!primaryGroup.subGroups.has(secondaryKey)) {
					primaryGroup.subGroups.set(secondaryKey, {
						totalTime: 0,
						entryCount: 0,
						entries: []
					});
				}

				const secondaryGroup = primaryGroup.subGroups.get(secondaryKey)!;
				secondaryGroup.totalTime += entryDuration;
				secondaryGroup.entryCount++;
				secondaryGroup.entries.push({ entry, filePath, project, noteName });
			}
		}

		// Convert to array
		return Array.from(grouped.entries()).map(([group, stats]) => ({
			group,
			totalTime: stats.totalTime,
			entryCount: stats.entryCount,
			entries: stats.entries,
			subGroups: stats.subGroups
		}));
	}

	async renderChart(container: HTMLElement, data: Array<{ group: string; totalTime: number }>, totalTime: number) {
		container.empty();
		container.createEl('h4', { text: 'Time Distribution' });

		// Dimensions in viewBox coordinates
		const viewBoxWidth = 1000; // Wide viewBox for proper aspect ratio
		const chartHeight = 250; // Height of bar area
		const labelHeight = 80; // Space for labels below bars
		const totalHeight = chartHeight + labelHeight;
		const padding = 40;
		const chartAreaWidth = viewBoxWidth - (padding * 2);
		
		const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
		svg.setAttribute('class', 'fulcrum-timer-reports-chart');
		svg.setAttribute('width', '100%');
		svg.setAttribute('height', '300'); // Fixed pixel height
		svg.setAttribute('viewBox', `0 0 ${viewBoxWidth} ${totalHeight}`);
		svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
		container.appendChild(svg);

		// Bar chart
		const maxTime = Math.max(...data.map(d => d.totalTime));
		const barCount = data.length;
		const barWidth = chartAreaWidth / barCount; // Each bar gets equal width in viewBox
		const maxBarHeight = chartHeight - padding * 2;
		const defaultColors = [
			'#4A90E2', '#50C878', '#FF6B6B', '#FFD93D', 
			'#9B59B6', '#E67E22', '#1ABC9C', '#E74C3C'
		];

		// Fetch project colors if grouping by project
		const isGroupingByProject = this.groupBy === 'project';
		const dataWithColors = await Promise.all(data.map(async (item, index) => {
			let color = defaultColors[index % defaultColors.length];
			if (isGroupingByProject) {
				const projectColor = await this.plugin.getProjectColor(item.group);
				if (projectColor) {
					color = projectColor;
				}
			}
			return { ...item, color };
		}));

		dataWithColors.forEach((item, index) => {
			const barHeight = maxTime > 0 ? (item.totalTime / maxTime) * maxBarHeight : 0;
			const x = padding + index * barWidth;
			const y = chartHeight - padding - barHeight;

			// Bar with small gap between bars
			const barGap = barWidth * 0.1; // 10% gap
			const actualBarWidth = barWidth - barGap;
			
			const rect = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
			rect.setAttribute('x', (x + barGap / 2).toString());
			rect.setAttribute('y', y.toString());
			rect.setAttribute('width', actualBarWidth.toString());
			rect.setAttribute('height', barHeight.toString());
			rect.setAttribute('fill', item.color);
			rect.setAttribute('rx', '4');
			svg.appendChild(rect);

			// Label - rotated if many bars, otherwise horizontal
			const labelY = chartHeight + 10;
			
			// Use foreignObject for better text wrapping
			const foreignObject = document.createElementNS('http://www.w3.org/2000/svg', 'foreignObject');
			foreignObject.setAttribute('x', (x + barGap / 2).toString());
			foreignObject.setAttribute('y', labelY.toString());
			foreignObject.setAttribute('width', actualBarWidth.toString());
			foreignObject.setAttribute('height', labelHeight.toString());
			
			const labelDiv = document.createElement('div');
			labelDiv.setAttribute('class', 'fulcrum-timer-chart-label');
			labelDiv.style.width = '100%';
			labelDiv.style.height = '100%';
			labelDiv.style.display = 'flex';
			labelDiv.style.alignItems = 'flex-start';
			labelDiv.style.justifyContent = 'center';
			labelDiv.style.fontSize = barCount > 15 ? '9px' : barCount > 10 ? '10px' : '11px';
			// Color the label with project color if grouping by project
			labelDiv.style.color = isGroupingByProject ? item.color : 'var(--text-muted)';
			labelDiv.style.textAlign = 'center';
			labelDiv.style.wordWrap = 'break-word';
			labelDiv.style.overflowWrap = 'break-word';
			labelDiv.style.lineHeight = '1.2';
			labelDiv.style.padding = '0 2px';
			
			// Rotate text if there are many bars
			if (barCount > 10) {
				labelDiv.style.writingMode = 'vertical-rl';
				labelDiv.style.textOrientation = 'mixed';
				labelDiv.style.transform = 'rotate(180deg)';
				labelDiv.style.alignItems = 'center';
			}
			
			labelDiv.textContent = item.group;
			foreignObject.appendChild(labelDiv);
			svg.appendChild(foreignObject);
		});
	}
}

class CalendarDrawChoiceModal extends Modal {
	constructor(
		app: App,
		private readonly onChoose: (mode: 'plan' | 'log') => void | Promise<void>,
	) {
		super(app);
	}

	onOpen(): void {
		const { contentEl } = this;
		contentEl.empty();
		contentEl.createEl('h2', { text: 'New calendar block' });
		contentEl.createEl('p', {
			text: 'Plan a block (intent only) or log time (creates a timer note with a completed interval).',
		});
		const row = contentEl.createDiv({ cls: 'fulcrum-timer-calendar-draw-modal-buttons' });
		const planBtn = row.createEl('button', { text: 'Plan', cls: 'mod-cta' });
		planBtn.onclick = () => {
			void Promise.resolve(this.onChoose('plan'));
			this.close();
		};
		const logBtn = row.createEl('button', { text: 'Log time' });
		logBtn.onclick = () => {
			void Promise.resolve(this.onChoose('log'));
			this.close();
		};
		const cancel = row.createEl('button', { text: 'Cancel' });
		cancel.onclick = () => this.close();
	}

	onClose(): void {
		this.contentEl.empty();
	}
}

/**
 * Calendar View for Lapse Tracker
 * Displays time entries in a calendar grid similar to TaskNotes
 * Supports day, 3-day, week, and month views
 */
class TimerCalendarView extends ItemView {
	plugin: TimerModule;
	embedContainer: HTMLElement | null = null;
	viewType: 'day' | '3day' | 'week' | 'month' = 'week';
	currentDate: Date = new Date();
	refreshInterval: number | null = null;
	
	// Drag state
	dragState: {
		type: 'resize-start' | 'resize-end' | 'move' | 'resize-planned-start' | 'resize-planned-end' | 'create' | null;
		entryBlock: HTMLElement | null;
		entryData: { file: TFile; entry: TimeEntry } | null;
		plannedData: { file: TFile; block: PlannedBlock; dateIso: string } | null;
		startY: number;
		startTime: number;
		dayColumn: HTMLElement | null;
		previewBlock: HTMLElement | null;
	} = {
		type: null,
		entryBlock: null,
		entryData: null,
		plannedData: null,
		startY: 0,
		startTime: 0,
		dayColumn: null,
		previewBlock: null
	};

	constructor(leaf: WorkspaceLeaf, plugin: TimerModule) {
		super(leaf);
		this.plugin = plugin;
	}

	getViewType(): string {
		return 'fulcrum-timer-calendar';
	}

	getDisplayText(): string {
		return 'Time Calendar';
	}

	getIcon(): string {
		return 'calendar';
	}

	async onOpen() {
		await this.render();
		// Refresh every minute to update active timers
		this.refreshInterval = window.setInterval(() => {
			this.updateActiveTimers();
		}, 60000);
	}

	async onClose() {
		if (this.refreshInterval) {
			window.clearInterval(this.refreshInterval);
			this.refreshInterval = null;
		}
	}

	async render() {
		const container = (this.embedContainer ?? this.containerEl.children[1]) as HTMLElement;
		container.empty();
		container.addClass('fulcrum-timer-calendar-view');

		// Header with navigation and view type selector
		const header = container.createDiv({ cls: 'fulcrum-timer-calendar-header' });
		
		// Left side: Navigation
		const navSection = header.createDiv({ cls: 'fulcrum-timer-calendar-nav' });
		const prevBtn = navSection.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': 'Previous' } });
		setIcon(prevBtn, 'chevron-left');
		prevBtn.onclick = () => {
			this.navigateDate(-1);
		};

		const todayBtn = navSection.createEl('button', { text: 'Today', cls: 'fulcrum-timer-calendar-today-btn' });
		todayBtn.onclick = () => {
			this.currentDate = new Date();
			this.render();
		};

		const nextBtn = navSection.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': 'Next' } });
		setIcon(nextBtn, 'chevron-right');
		nextBtn.onclick = () => {
			this.navigateDate(1);
		};

		// Center: Date range display
		const dateDisplay = header.createDiv({ cls: 'fulcrum-timer-calendar-date-display' });
		this.updateDateDisplay(dateDisplay);

		// Right side: View type selector and refresh
		const controlsSection = header.createDiv({ cls: 'fulcrum-timer-calendar-controls' });
		
		const viewTypeSelect = controlsSection.createEl('select', { cls: 'fulcrum-timer-calendar-view-select' });
		viewTypeSelect.createEl('option', { text: 'Day', value: 'day' });
		viewTypeSelect.createEl('option', { text: '3 Days', value: '3day' });
		viewTypeSelect.createEl('option', { text: 'Week', value: 'week' });
		viewTypeSelect.createEl('option', { text: 'Month', value: 'month' });
		viewTypeSelect.value = this.viewType;
		viewTypeSelect.onchange = () => {
			this.viewType = viewTypeSelect.value as 'day' | '3day' | 'week' | 'month';
			this.render();
		};

		const refreshBtn = controlsSection.createEl('button', { cls: 'clickable-icon', attr: { 'aria-label': 'Refresh' } });
		setIcon(refreshBtn, 'refresh-cw');
		refreshBtn.onclick = async () => {
			this.plugin.timeData.clear();
			await this.render();
		};

		// Calendar grid
		await this.renderCalendarGrid(container as HTMLElement);
	}

	updateDateDisplay(container: HTMLElement) {
		container.empty();
		const startDate = this.getViewStartDate();
		const endDate = this.getViewEndDate();
		
		if (this.viewType === 'day') {
			container.textContent = startDate.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
		} else if (this.viewType === '3day') {
			container.textContent = `${startDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} - ${endDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`;
		} else if (this.viewType === 'week') {
			container.textContent = `${startDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} - ${endDate.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`;
		} else {
			container.textContent = startDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
		}
	}

	getViewStartDate(): Date {
		const date = new Date(this.currentDate);
		if (this.viewType === 'week') {
			// Start of week (Sunday = 0, or Monday = 1 based on settings)
			const firstDay = this.plugin.settings.firstDayOfWeek;
			const day = date.getDay();
			const diff = day < firstDay ? day - firstDay + 7 : day - firstDay;
			date.setDate(date.getDate() - diff);
		} else if (this.viewType === 'month') {
			date.setDate(1); // First day of month
		}
		date.setHours(0, 0, 0, 0);
		return date;
	}

	getViewEndDate(): Date {
		const startDate = this.getViewStartDate();
		const endDate = new Date(startDate);
		
		if (this.viewType === 'day') {
			// Same day
		} else if (this.viewType === '3day') {
			endDate.setDate(endDate.getDate() + 2);
		} else if (this.viewType === 'week') {
			endDate.setDate(endDate.getDate() + 6);
		} else if (this.viewType === 'month') {
			endDate.setMonth(endDate.getMonth() + 1);
			endDate.setDate(0); // Last day of month
		}
		endDate.setHours(23, 59, 59, 999);
		return endDate;
	}

	navigateDate(direction: number) {
		if (this.viewType === 'day') {
			this.currentDate.setDate(this.currentDate.getDate() + direction);
		} else if (this.viewType === '3day') {
			this.currentDate.setDate(this.currentDate.getDate() + (direction * 3));
		} else if (this.viewType === 'week') {
			this.currentDate.setDate(this.currentDate.getDate() + (direction * 7));
		} else if (this.viewType === 'month') {
			this.currentDate.setMonth(this.currentDate.getMonth() + direction);
		}
		this.render();
	}

	async renderCalendarGrid(container: HTMLElement) {
		const gridContainer = container.createDiv({ cls: 'fulcrum-timer-calendar-grid-container' });
		
		// Get all time entries in the date range
		const startDate = this.getViewStartDate();
		const endDate = this.getViewEndDate();
		const entries = await this.getAllEntriesInRange(startDate, endDate);
		const planned = await this.plugin.getAllPlannedInRange(startDate, endDate);

		if (this.viewType === 'month') {
			await this.renderMonthView(gridContainer, entries, planned, startDate);
		} else {
			await this.renderTimeSlotView(gridContainer, entries, planned, startDate, endDate);
		}
	}

	async getAllEntriesInRange(startDate: Date, endDate: Date): Promise<Array<{
		file: TFile;
		entry: TimeEntry;
		project: string | null;
		noteName: string;
	}>> {
		const allEntries: Array<{
			file: TFile;
			entry: TimeEntry;
			project: string | null;
			noteName: string;
		}> = [];

		const markdownFiles = this.plugin.app.vault.getMarkdownFiles();
		const startTime = startDate.getTime();
		const endTime = endDate.getTime();

		for (const file of markdownFiles) {
			if (this.plugin.isFileExcluded(file.path)) {
				continue;
			}

			const { entries, project } = await this.plugin.getCachedOrLoadEntries(file.path);
			let noteName = file.basename;
			if (this.plugin.settings.hideTimestampsInViews) {
				noteName = this.plugin.removeTimestampFromFileName(noteName);
			}

			for (const entry of entries) {
				if (entry.startTime) {
					const entryStart = entry.startTime;
					const entryEnd = entry.endTime || Date.now();
					
					// Check if entry overlaps with the date range
					if (entryStart <= endTime && entryEnd >= startTime) {
						allEntries.push({
							file,
							entry,
							project,
							noteName
						});
					}
				}
			}
		}

		return allEntries;
	}

	async renderTimeSlotView(container: HTMLElement, entries: Array<{
		file: TFile;
		entry: TimeEntry;
		project: string | null;
		noteName: string;
	}>, planned: Array<{ file: TFile; block: PlannedBlock; dateIso: string }>, startDate: Date, endDate: Date) {
		// Create calendar grid
		const grid = container.createDiv({ cls: 'fulcrum-timer-calendar-grid' });
		
		// Time slots column (left side)
		const timeColumn = grid.createDiv({ cls: 'fulcrum-timer-calendar-time-column' });
		timeColumn.createDiv({ cls: 'fulcrum-timer-calendar-time-header' }); // Empty header for day columns
		
		// Generate time slots (every 30 minutes from 00:00 to 23:30)
		const timeSlots: string[] = [];
		for (let hour = 0; hour < 24; hour++) {
			for (let minute = 0; minute < 60; minute += 30) {
				const timeStr = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
				timeSlots.push(timeStr);
			}
		}

		for (const timeSlot of timeSlots) {
			const slot = timeColumn.createDiv({ cls: 'fulcrum-timer-calendar-time-slot' });
			slot.textContent = timeSlot;
		}

		// Day columns
		const days: Date[] = [];
		const currentDay = new Date(startDate);
		while (currentDay <= endDate) {
			days.push(new Date(currentDay));
			currentDay.setDate(currentDay.getDate() + 1);
		}

		const daysContainer = grid.createDiv({ cls: 'fulcrum-timer-calendar-days-container' });
		
		// Day headers
		const dayHeaders = daysContainer.createDiv({ cls: 'fulcrum-timer-calendar-day-headers' });
		for (const day of days) {
			const header = dayHeaders.createDiv({ cls: 'fulcrum-timer-calendar-day-header' });
			header.createDiv({ 
				text: day.toLocaleDateString('en-US', { weekday: 'short' }),
				cls: 'fulcrum-timer-calendar-day-weekday'
			});
			header.createDiv({ 
				text: String(day.getDate()),
				cls: 'fulcrum-timer-calendar-day-number'
			});
		}

		// Day columns with time slots
		const dayColumns = daysContainer.createDiv({ cls: 'fulcrum-timer-calendar-day-columns' });
		for (const day of days) {
			const dayColumn = dayColumns.createDiv({ cls: 'fulcrum-timer-calendar-day-column' });
			dayColumn.dataset.day = day.toISOString();
			const dayStart = new Date(day);
			dayStart.setHours(0, 0, 0, 0);
			const dayEnd = new Date(day);
			dayEnd.setHours(23, 59, 59, 999);
			const dayIso = this.plugin.localDateIso(dayStart);

			// Create time slot containers
			for (const timeSlot of timeSlots) {
				const slot = dayColumn.createDiv({ cls: 'fulcrum-timer-calendar-day-slot' });
				slot.dataset.time = timeSlot;
			}

			// Add entries for this day
			const dayEntries = entries.filter(item => {
				if (!item.entry.startTime) return false;
				const entryDate = new Date(item.entry.startTime);
				return entryDate >= dayStart && entryDate <= dayEnd;
			});

			for (const item of dayEntries) {
				await this.renderEntryBlock(dayColumn, item, dayStart);
			}

			const dayPlanned = planned.filter((p) => p.dateIso === dayIso);
			for (const p of dayPlanned) {
				await this.renderPlannedBlock(dayColumn, p, dayStart);
			}

			// Setup drag-and-drop handlers for moving entries between days
			this.setupDayColumnDragDrop(dayColumn, dayStart);
			
			// Setup click-drag to create new entries
			this.setupDayColumnCreate(dayColumn, dayStart);
		}
	}

	async renderEntryBlock(dayColumn: HTMLElement, item: {
		file: TFile;
		entry: TimeEntry;
		project: string | null;
		noteName: string;
	}, dayStart: Date) {
		if (!item.entry.startTime) return;

		const entryStart = new Date(item.entry.startTime);
		const entryEnd = item.entry.endTime ? new Date(item.entry.endTime) : new Date();
		
		// Calculate position and height
		const slotHeight = 60; // 30 minutes = 60px
		const minutesPerSlot = 30;
		const startMinutes = entryStart.getHours() * 60 + entryStart.getMinutes();
		const endMinutes = entryEnd.getHours() * 60 + entryEnd.getMinutes();
		const durationMinutes = endMinutes - startMinutes;

		const top = (startMinutes / minutesPerSlot) * slotHeight;
		const height = Math.max((durationMinutes / minutesPerSlot) * slotHeight, 20); // Minimum 20px height

		// Create entry block
		const block = dayColumn.createDiv({ cls: 'fulcrum-timer-calendar-entry-block' });
		block.style.top = `${top}px`;
		block.style.height = `${height}px`;
		block.draggable = true;
		block.dataset.entryId = item.entry.id;
		block.dataset.filePath = item.file.path;
		
		// Color by project if available
		if (item.project) {
			const projectColor = await this.plugin.getProjectColor(item.project);
			if (projectColor) {
				block.style.borderLeftColor = projectColor;
				block.style.borderLeftWidth = '3px';
				block.style.borderLeftStyle = 'solid';
			}
		}

		// Drag handles for resizing
		const resizeStartHandle = block.createDiv({ cls: 'fulcrum-timer-calendar-resize-handle fulcrum-timer-calendar-resize-start' });
		resizeStartHandle.title = 'Drag to change start time';
		
		const resizeEndHandle = block.createDiv({ cls: 'fulcrum-timer-calendar-resize-handle fulcrum-timer-calendar-resize-end' });
		resizeEndHandle.title = 'Drag to change end time';

		// Entry content
		const label = block.createDiv({ cls: 'fulcrum-timer-calendar-entry-label' });
		label.textContent = item.entry.label || 'Untitled';
		label.title = `${item.noteName}${item.project ? ` - ${item.project}` : ''}`;

		const time = block.createDiv({ cls: 'fulcrum-timer-calendar-entry-time' });
		const startTimeStr = entryStart.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
		const endTimeStr = entryEnd.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
		time.textContent = `${startTimeStr} - ${endTimeStr}`;

		// Click handler to open note (but not if dragging)
		let isDragging = false;
		block.onmousedown = (e) => {
			if (e.target === resizeStartHandle || e.target === resizeEndHandle) {
				return; // Let resize handles handle their own events
			}
			isDragging = false;
			const startX = e.clientX;
			const startY = e.clientY;
			
			const onMouseMove = (moveEvent: MouseEvent) => {
				const deltaX = Math.abs(moveEvent.clientX - startX);
				const deltaY = Math.abs(moveEvent.clientY - startY);
				if (deltaX > 5 || deltaY > 5) {
					isDragging = true;
				}
			};
			
			const onMouseUp = async (upEvent: MouseEvent) => {
				document.removeEventListener('mousemove', onMouseMove);
				document.removeEventListener('mouseup', onMouseUp);
				if (!isDragging) {
					await this.openNoteModal(item.file, item.entry);
				}
			};
			
			document.addEventListener('mousemove', onMouseMove);
			document.addEventListener('mouseup', onMouseUp);
		};

		// Drag handlers for moving between days
		block.ondragstart = (e) => {
			if (e.target === resizeStartHandle || e.target === resizeEndHandle) {
				e.preventDefault();
				return;
			}
			this.dragState.type = 'move';
			this.dragState.entryBlock = block;
			this.dragState.entryData = { file: item.file, entry: item.entry };
			this.dragState.plannedData = null;
			this.dragState.startTime = item.entry.startTime!;
			e.dataTransfer!.effectAllowed = 'move';
			block.addClass('fulcrum-timer-calendar-entry-dragging');
		};

		block.ondragend = () => {
			block.removeClass('fulcrum-timer-calendar-entry-dragging');
			this.dragState.type = null;
			this.dragState.entryBlock = null;
			this.dragState.entryData = null;
			this.dragState.plannedData = null;
		};

		// Resize handle handlers
		this.setupResizeHandle(resizeStartHandle, block, item, dayStart, 'start');
		this.setupResizeHandle(resizeEndHandle, block, item, dayStart, 'end');

		// Add active indicator if timer is running
		if (!item.entry.endTime) {
			block.addClass('fulcrum-timer-calendar-entry-active');
			const activeIndicator = block.createDiv({ cls: 'fulcrum-timer-calendar-entry-active-indicator' });
			activeIndicator.textContent = '●';
		}
	}

	async renderPlannedBlock(
		dayColumn: HTMLElement,
		item: { file: TFile; block: PlannedBlock; dateIso: string },
		dayStart: Date,
	) {
		const blockData = item.block;
		const entryStart = new Date(blockData.startTime);
		const entryEnd = new Date(blockData.endTime);
		const slotHeight = 60;
		const minutesPerSlot = 30;
		const startMinutes = entryStart.getHours() * 60 + entryStart.getMinutes();
		const endMinutes = entryEnd.getHours() * 60 + entryEnd.getMinutes();
		const durationMinutes = endMinutes - startMinutes;
		const top = (startMinutes / minutesPerSlot) * slotHeight;
		const height = Math.max((durationMinutes / minutesPerSlot) * slotHeight, 20);

		const block = dayColumn.createDiv({
			cls: 'fulcrum-timer-calendar-entry-block fulcrum-timer-calendar-planned-block',
		});
		block.style.top = `${top}px`;
		block.style.height = `${height}px`;
		block.draggable = true;
		block.dataset.plannedId = blockData.id;
		block.dataset.dateIso = item.dateIso;

		if (blockData.project) {
			const projectColor = await this.plugin.getProjectColor(blockData.project);
			if (projectColor) {
				block.style.borderLeftColor = projectColor;
				block.style.borderLeftWidth = '3px';
				block.style.borderLeftStyle = 'dashed';
			}
		}

		const resizeStartHandle = block.createDiv({ cls: 'fulcrum-timer-calendar-resize-handle fulcrum-timer-calendar-resize-start' });
		resizeStartHandle.title = 'Drag to change start time';
		const resizeEndHandle = block.createDiv({ cls: 'fulcrum-timer-calendar-resize-handle fulcrum-timer-calendar-resize-end' });
		resizeEndHandle.title = 'Drag to change end time';

		const label = block.createDiv({ cls: 'fulcrum-timer-calendar-entry-label' });
		label.textContent = blockData.label || 'Planned';
		label.title = 'Planned (not logged)';

		const time = block.createDiv({ cls: 'fulcrum-timer-calendar-entry-time' });
		const startTimeStr = entryStart.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
		const endTimeStr = entryEnd.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
		time.textContent = `${startTimeStr} - ${endTimeStr}`;

		let isDragging = false;
		block.onmousedown = (e) => {
			if (e.target === resizeStartHandle || e.target === resizeEndHandle) return;
			isDragging = false;
			const startX = e.clientX;
			const startY = e.clientY;
			const onMouseMove = (moveEvent: MouseEvent) => {
				if (Math.abs(moveEvent.clientX - startX) > 5 || Math.abs(moveEvent.clientY - startY) > 5) {
					isDragging = true;
				}
			};
			const onMouseUp = async () => {
				document.removeEventListener('mousemove', onMouseMove);
				document.removeEventListener('mouseup', onMouseUp);
				if (!isDragging) {
					await this.openPlannedBlockMenu(item);
				}
			};
			document.addEventListener('mousemove', onMouseMove);
			document.addEventListener('mouseup', onMouseUp);
		};

		block.ondragstart = (e) => {
			if (e.target === resizeStartHandle || e.target === resizeEndHandle) {
				e.preventDefault();
				return;
			}
			this.dragState.type = 'move';
			this.dragState.plannedData = { file: item.file, block: blockData, dateIso: item.dateIso };
			this.dragState.entryData = null;
			this.dragState.entryBlock = block;
			this.dragState.startTime = blockData.startTime;
			e.dataTransfer!.effectAllowed = 'move';
			try {
				e.dataTransfer!.setData(
					FULCRUM_PLANNED_DRAG_MIME,
					JSON.stringify({
						kind: 'fulcrum-timer-planned',
						id: blockData.id,
						dateIso: item.dateIso,
						startTime: blockData.startTime,
						endTime: blockData.endTime,
						label: blockData.label,
						project: blockData.project,
					}),
				);
			} catch {
				/* ignore */
			}
			block.addClass('fulcrum-timer-calendar-entry-dragging');
		};

		block.ondragend = () => {
			block.removeClass('fulcrum-timer-calendar-entry-dragging');
			this.dragState.type = null;
			this.dragState.entryBlock = null;
			this.dragState.plannedData = null;
			this.dragState.entryData = null;
		};

		this.setupPlannedResizeHandle(resizeStartHandle, block, item, dayStart, 'start');
		this.setupPlannedResizeHandle(resizeEndHandle, block, item, dayStart, 'end');
	}

	async openPlannedBlockMenu(item: { file: TFile; block: PlannedBlock; dateIso: string }) {
		const menu = new Modal(this.plugin.app);
		menu.contentEl.createEl('h2', { text: 'Planned block' });
		menu.contentEl.createEl('p', { text: item.block.label });
		const row = menu.contentEl.createDiv({ cls: 'fulcrum-timer-calendar-draw-modal-buttons' });
		const openBtn = row.createEl('button', { text: 'Open planner note', cls: 'mod-cta' });
		openBtn.onclick = () => {
			void this.plugin.app.workspace.openLinkText(item.file.path, '', false);
			menu.close();
		};
		const timerBtn = row.createEl('button', { text: 'Quick start timer' });
		timerBtn.onclick = () => {
			menu.close();
			new TimerQuickStartModal(this.plugin.app, this.plugin).open();
		};
		const doneBtn = row.createEl('button', { text: 'Remove plan' });
		doneBtn.onclick = async () => {
			await this.plugin.deletePlannedBlockApi(item.block.id, item.dateIso);
			menu.close();
			await this.render();
		};
		menu.open();
	}

	setupPlannedResizeHandle(
		handle: HTMLElement,
		block: HTMLElement,
		item: { file: TFile; block: PlannedBlock; dateIso: string },
		dayStart: Date,
		type: 'start' | 'end',
	) {
		handle.onmousedown = (e) => {
			e.stopPropagation();
			e.preventDefault();
			const slotHeight = 60;
			const minutesPerSlot = 30;
			const entryStart = new Date(item.block.startTime);
			const entryEnd = new Date(item.block.endTime);
			this.dragState.type = type === 'start' ? 'resize-planned-start' : 'resize-planned-end';
			this.dragState.entryBlock = block;
			this.dragState.plannedData = item;
			this.dragState.entryData = null;
			this.dragState.startY = e.clientY;
			this.dragState.startTime = type === 'start' ? entryStart.getTime() : entryEnd.getTime();
			this.dragState.dayColumn = block.parentElement as HTMLElement;
			const dayColumnRect = this.dragState.dayColumn.getBoundingClientRect();
			const initialY = e.clientY - dayColumnRect.top;
			const onMouseMove = (moveEvent: MouseEvent) => {
				const currentY = moveEvent.clientY - dayColumnRect.top;
				const deltaY = currentY - initialY;
				const deltaMinutes = (deltaY / slotHeight) * minutesPerSlot;
				let newTime = this.dragState.startTime + deltaMinutes * 60 * 1000;
				newTime = this.snapTo5Minutes(newTime);
				if (type === 'start') {
					const newStart = new Date(newTime);
					const currentEnd = new Date(item.block.endTime);
					if (currentEnd.getTime() - newStart.getTime() <= 0) return;
					const sm = newStart.getHours() * 60 + newStart.getMinutes();
					const top = (sm / minutesPerSlot) * slotHeight;
					const height =
						((currentEnd.getTime() - newStart.getTime()) / 60000 / minutesPerSlot) * slotHeight;
					block.style.top = `${top}px`;
					block.style.height = `${Math.max(height, 20)}px`;
				} else {
					const currentStart = new Date(item.block.startTime);
					const newEnd = new Date(newTime);
					if (newEnd.getTime() - currentStart.getTime() <= 0) return;
					const height =
						((newEnd.getTime() - currentStart.getTime()) / 60000 / minutesPerSlot) * slotHeight;
					block.style.height = `${Math.max(height, 20)}px`;
				}
			};
			const onMouseUp = async (upEvent: MouseEvent) => {
				document.removeEventListener('mousemove', onMouseMove);
				document.removeEventListener('mouseup', onMouseUp);
				const currentY = upEvent.clientY - dayColumnRect.top;
				const deltaY = currentY - initialY;
				const deltaMinutes = (deltaY / slotHeight) * minutesPerSlot;
				let newTime = this.dragState.startTime + deltaMinutes * 60 * 1000;
				newTime = this.snapTo5Minutes(newTime);
				if (type === 'start') {
					await this.plugin.updatePlannedBlockTimes(item.dateIso, item.block.id, newTime, item.block.endTime);
				} else {
					await this.plugin.updatePlannedBlockTimes(item.dateIso, item.block.id, item.block.startTime, newTime);
				}
				await this.render();
			};
			document.addEventListener('mousemove', onMouseMove);
			document.addEventListener('mouseup', onMouseUp);
		};
	}

	async renderMonthView(container: HTMLElement, entries: Array<{
		file: TFile;
		entry: TimeEntry;
		project: string | null;
		noteName: string;
	}>, planned: Array<{ file: TFile; block: PlannedBlock; dateIso: string }>, startDate: Date) {
		// Month view - simplified calendar grid
		const monthGrid = container.createDiv({ cls: 'fulcrum-timer-calendar-month-grid' });
		
		// Weekday headers
		const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
		const weekdayHeader = monthGrid.createDiv({ cls: 'fulcrum-timer-calendar-month-weekdays' });
		for (const day of weekdays) {
			weekdayHeader.createDiv({ text: day, cls: 'fulcrum-timer-calendar-month-weekday' });
		}

		// Calendar days
		const firstDay = new Date(startDate);
		const lastDay = new Date(startDate);
		lastDay.setMonth(lastDay.getMonth() + 1);
		lastDay.setDate(0); // Last day of month

		const daysGrid = monthGrid.createDiv({ cls: 'fulcrum-timer-calendar-month-days' });
		
		// Fill empty cells for days before month starts
		const firstDayOfWeek = firstDay.getDay();
		for (let i = 0; i < firstDayOfWeek; i++) {
			daysGrid.createDiv({ cls: 'fulcrum-timer-calendar-month-day empty' });
		}

		// Render each day of the month
		const currentDay = new Date(firstDay);
		while (currentDay <= lastDay) {
			const dayCell = daysGrid.createDiv({ cls: 'fulcrum-timer-calendar-month-day' });
			dayCell.createDiv({ 
				text: String(currentDay.getDate()),
				cls: 'fulcrum-timer-calendar-month-day-number'
			});

			// Get entries for this day
			const dayStart = new Date(currentDay);
			dayStart.setHours(0, 0, 0, 0);
			const dayEnd = new Date(currentDay);
			dayEnd.setHours(23, 59, 59, 999);

			const dayEntries = entries.filter(item => {
				if (!item.entry.startTime) return false;
				const entryDate = new Date(item.entry.startTime);
				return entryDate >= dayStart && entryDate <= dayEnd;
			});
			const dayIso = this.plugin.localDateIso(dayStart);
			const dayPlanned = planned.filter((p) => p.dateIso === dayIso);

			if (dayEntries.length > 0 || dayPlanned.length > 0) {
				if (dayEntries.length > 0) {
					const totalTime = dayEntries.reduce((sum, item) => {
						if (item.entry.startTime && item.entry.endTime) {
							return sum + item.entry.duration;
						} else if (item.entry.startTime) {
							return sum + (Date.now() - item.entry.startTime);
						}
						return sum;
					}, 0);

					const timeDisplay = dayCell.createDiv({ cls: 'fulcrum-timer-calendar-month-day-time' });
					timeDisplay.textContent = this.plugin.formatTimeForButton(totalTime);
					
					const countDisplay = dayCell.createDiv({ cls: 'fulcrum-timer-calendar-month-day-count' });
					countDisplay.textContent = `${dayEntries.length} entry${dayEntries.length !== 1 ? 'ies' : 'y'}`;
				}
				if (dayPlanned.length > 0) {
					dayCell.createDiv({
						text: `${dayPlanned.length} planned`,
						cls: 'fulcrum-timer-calendar-month-day-planned',
					});
				}

				dayCell.addClass('has-entries');
				dayCell.onclick = () => {
					this.currentDate = new Date(currentDay);
					this.viewType = 'day';
					this.render();
				};
			}

			currentDay.setDate(currentDay.getDate() + 1);
		}
	}

	async openNoteModal(file: TFile, entry: TimeEntry) {
		// Open the note file
		await this.plugin.app.workspace.openLinkText(file.path, '', false);
		
		// TODO: Could enhance this to scroll to the entry or highlight it
		// For now, just opening the note is sufficient
	}

	setupResizeHandle(handle: HTMLElement, block: HTMLElement, item: {
		file: TFile;
		entry: TimeEntry;
		project: string | null;
		noteName: string;
	}, dayStart: Date, type: 'start' | 'end') {
		handle.onmousedown = (e) => {
			e.stopPropagation();
			e.preventDefault();
			
			const slotHeight = 60;
			const minutesPerSlot = 30;
			const entryStart = new Date(item.entry.startTime!);
			const entryEnd = item.entry.endTime ? new Date(item.entry.endTime) : new Date();
			
			this.dragState.type = type === 'start' ? 'resize-start' : 'resize-end';
			this.dragState.entryBlock = block;
			this.dragState.entryData = { file: item.file, entry: item.entry };
			this.dragState.plannedData = null;
			this.dragState.startY = e.clientY;
			this.dragState.startTime = type === 'start' ? entryStart.getTime() : entryEnd.getTime();
			this.dragState.dayColumn = block.parentElement as HTMLElement;
			
			const dayColumnRect = this.dragState.dayColumn.getBoundingClientRect();
			const initialY = e.clientY - dayColumnRect.top;
			
			const onMouseMove = (moveEvent: MouseEvent) => {
				const currentY = moveEvent.clientY - dayColumnRect.top;
				const deltaY = currentY - initialY;
				const deltaMinutes = (deltaY / slotHeight) * minutesPerSlot;
				
				let newTime = this.dragState.startTime + (deltaMinutes * 60 * 1000);
				newTime = this.snapTo5Minutes(newTime);
				
				// Update preview
				if (type === 'start') {
					const newStart = new Date(newTime);
					const currentEnd = item.entry.endTime ? new Date(item.entry.endTime) : new Date();
					const newDuration = currentEnd.getTime() - newStart.getTime();
					
					if (newDuration > 0) {
						const startMinutes = newStart.getHours() * 60 + newStart.getMinutes();
						const top = (startMinutes / minutesPerSlot) * slotHeight;
						const height = (newDuration / (60 * 1000) / minutesPerSlot) * slotHeight;
						
						block.style.top = `${top}px`;
						block.style.height = `${height}px`;
					}
				} else {
					const currentStart = new Date(item.entry.startTime!);
					const newEnd = new Date(newTime);
					const newDuration = newEnd.getTime() - currentStart.getTime();
					
					if (newDuration > 0) {
						const height = (newDuration / (60 * 1000) / minutesPerSlot) * slotHeight;
						block.style.height = `${height}px`;
					}
				}
			};
			
			const onMouseUp = async (upEvent: MouseEvent) => {
				document.removeEventListener('mousemove', onMouseMove);
				document.removeEventListener('mouseup', onMouseUp);
				
				const currentY = upEvent.clientY - dayColumnRect.top;
				const deltaY = currentY - initialY;
				const deltaMinutes = (deltaY / slotHeight) * minutesPerSlot;
				
				let newTime = this.dragState.startTime + (deltaMinutes * 60 * 1000);
				newTime = this.snapTo5Minutes(newTime);
				
				if (type === 'start') {
					await this.updateEntryTime(item.file, item.entry, 'start', newTime);
					await this.updateEntryBlockDisplay(block, item, dayStart);
				} else {
					await this.updateEntryTime(item.file, item.entry, 'end', newTime);
					await this.updateEntryBlockDisplay(block, item, dayStart);
				}
			};
			
			document.addEventListener('mousemove', onMouseMove);
			document.addEventListener('mouseup', onMouseUp);
		};
	}

	snapTo5Minutes(timestamp: number): number {
		const date = new Date(timestamp);
		const minutes = date.getMinutes();
		const snappedMinutes = Math.round(minutes / 5) * 5;
		date.setMinutes(snappedMinutes, 0, 0);
		return date.getTime();
	}

	async updateEntryTime(file: TFile, entry: TimeEntry, type: 'start' | 'end', newTime: number) {
		const { entries } = await this.plugin.getCachedOrLoadEntries(file.path);
		const entryIndex = entries.findIndex(e => e.id === entry.id);
		
		if (entryIndex === -1) return;
		
		if (type === 'start') {
			entries[entryIndex].startTime = newTime;
			// Recalculate duration if end time exists
			const endTime = entries[entryIndex].endTime;
			if (endTime !== null && endTime !== undefined) {
				entries[entryIndex].duration = endTime - newTime;
			}
		} else {
			entries[entryIndex].endTime = newTime;
			const startTime = entries[entryIndex].startTime;
			if (startTime !== null && startTime !== undefined) {
				entries[entryIndex].duration = newTime - startTime;
			}
		}
		
		// Update the entry object reference
		entry.startTime = entries[entryIndex].startTime;
		entry.endTime = entries[entryIndex].endTime;
		entry.duration = entries[entryIndex].duration;
		
		await this.plugin.updateFrontmatter(file.path);
	}

	async updateEntryBlockDisplay(block: HTMLElement, item: {
		file: TFile;
		entry: TimeEntry;
		project: string | null;
		noteName: string;
	}, dayStart: Date) {
		if (!item.entry.startTime) return;

		const entryStart = new Date(item.entry.startTime);
		const entryEnd = item.entry.endTime ? new Date(item.entry.endTime) : new Date();
		
		// Calculate position and height
		const slotHeight = 60; // 30 minutes = 60px
		const minutesPerSlot = 30;
		const startMinutes = entryStart.getHours() * 60 + entryStart.getMinutes();
		const endMinutes = entryEnd.getHours() * 60 + entryEnd.getMinutes();
		const durationMinutes = endMinutes - startMinutes;

		const top = (startMinutes / minutesPerSlot) * slotHeight;
		const height = Math.max((durationMinutes / minutesPerSlot) * slotHeight, 20); // Minimum 20px height

		// Update block position and size
		block.style.top = `${top}px`;
		block.style.height = `${height}px`;

		// Update time display
		const timeEl = block.querySelector('.fulcrum-timer-calendar-entry-time');
		if (timeEl) {
			const startTimeStr = entryStart.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
			const endTimeStr = entryEnd.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
			timeEl.textContent = `${startTimeStr} - ${endTimeStr}`;
		}
	}

	setupDayColumnDragDrop(dayColumn: HTMLElement, dayStart: Date) {
		dayColumn.ondragover = (e) => {
			e.preventDefault();
			e.dataTransfer!.dropEffect = 'move';
			dayColumn.addClass('fulcrum-timer-calendar-day-column-drag-over');
		};

		dayColumn.ondragleave = () => {
			dayColumn.removeClass('fulcrum-timer-calendar-day-column-drag-over');
		};

		dayColumn.ondrop = async (e) => {
			e.preventDefault();
			dayColumn.removeClass('fulcrum-timer-calendar-day-column-drag-over');

			let ext: string | null = null;
			try {
				ext = e.dataTransfer?.getData(FULCRUM_PLANNED_DRAG_MIME) || null;
			} catch {
				ext = null;
			}
			if (!ext) {
				try {
					ext = e.dataTransfer?.getData('text/plain') || null;
					if (ext && !ext.includes('fulcrum-timer-planned')) ext = null;
				} catch {
					/* ignore */
				}
			}
			if (ext) {
				try {
					const parsed = JSON.parse(ext) as { kind?: string; id?: string; dateIso?: string; startTime?: number; endTime?: number; label?: string; project?: string | null };
					if (parsed.kind === 'fulcrum-timer-planned' && parsed.id && parsed.dateIso && parsed.startTime != null && parsed.endTime != null) {
						const dayColumnRect = dayColumn.getBoundingClientRect();
						const dropY = e.clientY - dayColumnRect.top;
						const slotHeight = 60;
						const minutesPerSlot = 30;
						const dropMinutes = (dropY / slotHeight) * minutesPerSlot;
						const dropHours = Math.floor(dropMinutes / 60);
						const dropMins = Math.floor(dropMinutes % 60);
						const dropDay = new Date(dayColumn.dataset.day!);
						const newStart = new Date(dropDay);
						newStart.setHours(dropHours, dropMins, 0, 0);
						const snappedStart = this.snapTo5Minutes(newStart.getTime());
						const dur = parsed.endTime - parsed.startTime;
						const newEnd = snappedStart + dur;
						const toIso = this.plugin.localDateIso(dropDay);
						const blocks = await this.plugin.loadPlannedBlocksForDay(parsed.dateIso);
						const blk = blocks.find((b) => b.id === parsed.id);
						if (blk) {
							await this.plugin.movePlannedBlock(parsed.dateIso, blk, snappedStart, newEnd, toIso);
							await this.render();
							return;
						}
					}
				} catch (err) {
					console.error('Lapse: external planned drop', err);
				}
			}
			
			if (this.dragState.type === 'move' && this.dragState.plannedData) {
				const pd = this.dragState.plannedData;
				const dayColumnRect = dayColumn.getBoundingClientRect();
				const dropY = e.clientY - dayColumnRect.top;
				const slotHeight = 60;
				const minutesPerSlot = 30;
				const dropMinutes = (dropY / slotHeight) * minutesPerSlot;
				const dropHours = Math.floor(dropMinutes / 60);
				const dropMins = Math.floor(dropMinutes % 60);
				const dropDay = new Date(dayColumn.dataset.day!);
				const newStart = new Date(dropDay);
				newStart.setHours(dropHours, dropMins, 0, 0);
				const snappedStart = this.snapTo5Minutes(newStart.getTime());
				const dur = pd.block.endTime - pd.block.startTime;
				const newEnd = snappedStart + dur;
				const toIso = this.plugin.localDateIso(dropDay);
				await this.plugin.movePlannedBlock(pd.dateIso, pd.block, snappedStart, newEnd, toIso);
				await this.render();
				return;
			}

			if (this.dragState.type === 'move' && this.dragState.entryData) {
				const dayColumnRect = dayColumn.getBoundingClientRect();
				const dropY = e.clientY - dayColumnRect.top;
				
				const slotHeight = 60;
				const minutesPerSlot = 30;
				const dropMinutes = (dropY / slotHeight) * minutesPerSlot;
				const dropHours = Math.floor(dropMinutes / 60);
				const dropMins = Math.floor(dropMinutes % 60);
				
				const newStartTime = new Date(dayStart);
				newStartTime.setHours(dropHours, dropMins, 0, 0);
				const snappedTime = this.snapTo5Minutes(newStartTime.getTime());
				
				// Calculate time difference from original start
				const originalStart = new Date(this.dragState.startTime);
				const timeDiff = snappedTime - originalStart.getTime();
				
				// Update entry times
				const entry = this.dragState.entryData.entry;
				if (entry.startTime) {
					const newStart = entry.startTime + timeDiff;
					await this.updateEntryTime(this.dragState.entryData.file, entry, 'start', newStart);
					
					if (entry.endTime) {
						const newEnd = entry.endTime + timeDiff;
						await this.updateEntryTime(this.dragState.entryData.file, entry, 'end', newEnd);
					}
					
					// Check if entry moved to a different day - if so, we need to re-render
					const newEntryDate = new Date(newStart);
					const dropDay = new Date(dayColumn.dataset.day!);
					const sameDay = newEntryDate.getDate() === dropDay.getDate() &&
					                newEntryDate.getMonth() === dropDay.getMonth() &&
					                newEntryDate.getFullYear() === dropDay.getFullYear();
					
					if (sameDay && this.dragState.entryBlock) {
						// Same day - just update the block position
						const ds = new Date(dropDay);
						ds.setHours(0, 0, 0, 0);
						await this.updateEntryBlockDisplay(this.dragState.entryBlock, {
							file: this.dragState.entryData.file,
							entry: entry,
							project: null,
							noteName: ''
						}, ds);
					} else {
						// Different day - need to re-render to move block to new column
						await this.render();
					}
				}
			}
		};
	}

	setupDayColumnCreate(dayColumn: HTMLElement, dayStart: Date) {
		let isCreating = false;
		let createStartY = 0;
		let previewBlock: HTMLElement | null = null;
		
		dayColumn.onmousedown = (e) => {
			// Only create if clicking on empty space (not on an entry block)
			if ((e.target as HTMLElement).closest('.fulcrum-timer-calendar-entry-block')) {
				return;
			}
			
			const slotHeight = 60;
			const minutesPerSlot = 30;
			const dayColumnRect = dayColumn.getBoundingClientRect();
			const startY = e.clientY - dayColumnRect.top;
			
			// Calculate start time
			const startMinutes = (startY / slotHeight) * minutesPerSlot;
			const startHours = Math.floor(startMinutes / 60);
			const startMins = Math.floor(startMinutes % 60);
			
			const startTime = new Date(dayStart);
			startTime.setHours(startHours, startMins, 0, 0);
			const snappedStart = this.snapTo5Minutes(startTime.getTime());
			
			isCreating = true;
			createStartY = startY;
			
			// Create preview block
			previewBlock = dayColumn.createDiv({ cls: 'fulcrum-timer-calendar-entry-block fulcrum-timer-calendar-entry-preview' });
			previewBlock.style.top = `${startY}px`;
			previewBlock.style.height = '20px';
			previewBlock.createDiv({ cls: 'fulcrum-timer-calendar-entry-label', text: 'New entry...' });
			
			const onMouseMove = (moveEvent: MouseEvent) => {
				if (!isCreating || !previewBlock) return;
				
				const currentY = moveEvent.clientY - dayColumnRect.top;
				const height = Math.max(currentY - createStartY, 20);
				previewBlock!.style.height = `${height}px`;
			};
			
			const onMouseUp = async (upEvent: MouseEvent) => {
				if (!isCreating || !previewBlock) return;
				
				document.removeEventListener('mousemove', onMouseMove);
				document.removeEventListener('mouseup', onMouseUp);
				
				const dayColumnRect = dayColumn.getBoundingClientRect();
				const endY = upEvent.clientY - dayColumnRect.top;
				const endMinutes = (endY / slotHeight) * minutesPerSlot;
				const endHours = Math.floor(endMinutes / 60);
				const endMins = Math.floor(endMinutes % 60);
				
				const endTime = new Date(dayStart);
				endTime.setHours(endHours, endMins, 0, 0);
				const snappedEnd = this.snapTo5Minutes(endTime.getTime());
				
				if (snappedEnd > snappedStart) {
					const mode = this.plugin.settings.calendarDrawMode;
					if (mode === 'plan') {
						await this.createNewPlannedFromCalendar(snappedStart, snappedEnd, dayStart);
					} else if (mode === 'log') {
						await this.createNewEntryFromCalendar(snappedStart, snappedEnd);
					} else {
						new CalendarDrawChoiceModal(this.plugin.app, async (m) => {
							if (m === 'plan') await this.createNewPlannedFromCalendar(snappedStart, snappedEnd, dayStart);
							else await this.createNewEntryFromCalendar(snappedStart, snappedEnd);
						}).open();
					}
				}
				
				if (previewBlock) {
					previewBlock.remove();
					previewBlock = null;
				}
				
				isCreating = false;
			};
			
			document.addEventListener('mousemove', onMouseMove);
			document.addEventListener('mouseup', onMouseUp);
		};
	}

	async createNewPlannedFromCalendar(startTime: number, endTime: number, dayStart: Date) {
		const label = prompt('Label for planned block:');
		if (!label?.trim()) return;
		const iso = this.plugin.localDateIso(dayStart);
		await this.plugin.upsertPlannedBlockApi({
			label: label.trim(),
			startTime,
			endTime,
			dateIso: iso,
		});
		await this.render();
	}

	async createNewEntryFromCalendar(startTime: number, endTime: number) {
		// Prompt for label
		const label = prompt('Enter label for new time entry:');
		if (!label) return;

		const startDate = new Date(startTime);
		const title = label;
		const project = '';
		let body: string;
		let createdFromTemplateFile = false;
		try {
			body = await this.plugin.readAndApplyDefaultTimerTemplate({
				project,
				title,
				date: startDate
			});
			createdFromTemplateFile = !!this.plugin.settings.defaultTimerTemplate?.trim();
		} catch (e) {
			console.error('Lapse calendar: default timer template failed', e);
			const pk = this.plugin.settings.projectKey;
			const ek = this.plugin.settings.entriesKey;
			body = `---\n${pk}: ""\n${ek}: []\n---\n\n# ${label}\n`;
			createdFromTemplateFile = false;
		}

		const rel = this.plugin.buildTimerNoteRelativePath(startDate, {
			project: this.plugin.sanitizePathSegment(label),
			title: this.plugin.sanitizePathSegment(label)
		});
		const file = await this.plugin.createTimerNoteFromContent(rel, body);

		// Only merge the calendar slot via Lapse frontmatter rewrite for minimal notes. Template file
		// content is left untouched so Templater / custom YAML stay valid.
		const shouldInjectCalendarEntry = !createdFromTemplateFile;
		if (shouldInjectCalendarEntry) {
			await this.plugin.loadEntriesFromFrontmatter(file.path);
			let pageData = this.plugin.timeData.get(file.path);
			if (!pageData) {
				pageData = { entries: [], totalTimeTracked: 0 };
				this.plugin.timeData.set(file.path, pageData);
			}
			const duration = endTime - startTime;
			const entry: TimeEntry = {
				id: newTimerEntryId(),
				label: label,
				startTime: startTime,
				endTime: endTime,
				duration: duration,
				isPaused: false,
				tags: []
			};
			pageData.entries.push(entry);
			await this.plugin.updateFrontmatter(file.path);
		}

		await this.render();
	}

	updateActiveTimers() {
		// Update active timer blocks without full re-render
		const container = (this.embedContainer ?? this.containerEl.children[1]) as HTMLElement;
		const activeBlocks = container.querySelectorAll('.fulcrum-timer-calendar-entry-active');
		
		activeBlocks.forEach(block => {
			// Update time display for active entries
			// This is a simplified update - could be enhanced
		});
	}
}
