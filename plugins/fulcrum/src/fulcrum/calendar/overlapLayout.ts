/**
 * Side-by-side lanes for overlapping timed events in a day column (like Calendar.app / Google Calendar).
 * Events that overlap, directly or through a chain, form a cluster; each cluster is split into the fewest
 * lanes that keep its events from overlapping, and every event in the cluster gets the same lane count.
 */

export interface OverlapInput {
	key: string;
	startMinutes: number;
	durationMinutes: number | null;
}

export interface OverlapSlot {
	/** 0-based lane within the cluster. */
	lane: number;
	/** Number of lanes in the cluster. */
	lanes: number;
}

/** Events shorter than this still take this much room for layout, so short ones don't collide visually. */
export const MIN_LAYOUT_MINUTES = 30;

export function layoutOverlaps(events: OverlapInput[]): Map<string, OverlapSlot> {
	const items = events
		.map((e) => ({
			key: e.key,
			start: e.startMinutes,
			end: e.startMinutes + Math.max(e.durationMinutes ?? MIN_LAYOUT_MINUTES, MIN_LAYOUT_MINUTES),
		}))
		.sort((a, b) => a.start - b.start || b.end - a.end);

	const out = new Map<string, OverlapSlot>();
	let cluster: {key: string; lane: number}[] = [];
	let laneEnds: number[] = [];
	let clusterEnd = -Infinity;

	const flush = (): void => {
		const lanes = laneEnds.length;
		for (const c of cluster) out.set(c.key, {lane: c.lane, lanes});
		cluster = [];
		laneEnds = [];
		clusterEnd = -Infinity;
	};

	for (const it of items) {
		if (cluster.length > 0 && it.start >= clusterEnd) flush();
		let lane = laneEnds.findIndex((end) => end <= it.start);
		if (lane < 0) {
			lane = laneEnds.length;
			laneEnds.push(it.end);
		} else {
			laneEnds[lane] = it.end;
		}
		cluster.push({key: it.key, lane});
		clusterEnd = Math.max(clusterEnd, it.end);
	}
	if (cluster.length > 0) flush();
	return out;
}
