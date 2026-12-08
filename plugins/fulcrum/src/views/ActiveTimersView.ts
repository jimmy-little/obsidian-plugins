import {ItemView, WorkspaceLeaf} from "obsidian";
import {VIEW_ACTIVE_TIMERS} from "../fulcrum/constants";
import type {FulcrumHost} from "../fulcrum/pluginBridge";
import {TimerPanel} from "../timer/TimerPanel";

export class ActiveTimersView extends ItemView {
	private readonly host: FulcrumHost;
	/** Daybook mode: the timer panel (running timer, start, recent) instead of the plain list. */
	private panel: TimerPanel | null = null;

	constructor(leaf: WorkspaceLeaf, host: FulcrumHost) {
		super(leaf);
		this.host = host;
	}

	getViewType(): string {
		return VIEW_ACTIVE_TIMERS;
	}

	getDisplayText(): string {
		return this.host.timer.control ? "Timer" : "Active timers";
	}

	getIcon(): string {
		return "timer";
	}

	async onOpen(): Promise<void> {
		this.contentEl.empty();
		const control = this.host.timer.control;
		if (control) {
			this.panel = new TimerPanel(this.host, control);
			this.panel.mount(this.contentEl);
			return;
		}
		await this.host.timer.mountActiveTimersView(this.contentEl);
	}

	async onClose(): Promise<void> {
		if (this.panel) {
			this.panel.unmount();
			this.panel = null;
			return;
		}
		this.host.timer.unmountActiveTimersView();
	}
}
