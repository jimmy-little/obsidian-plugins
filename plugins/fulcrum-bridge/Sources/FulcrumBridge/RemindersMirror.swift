import Foundation

/// Mirrors Apple Reminders into Daybook (`POST /v1/reminders/sync`, Daybook migration 0030), read-only.
///
/// Reminders stays the source of truth. This reads it through remctl (which sees sections, tags, subtasks
/// and list groups that EventKit doesn't), adds EventKit's lastModified, and posts one full snapshot.
/// The server upserts it, tombstones what's missing, and only rewrites rows whose content changed.
///
/// When: at launch, a few seconds after EventKit reports a change (EKEventStoreChanged, which also fires
/// for iPhone edits once iCloud delivers them), and every `fullSyncMinutes` regardless, to catch changes
/// that may not raise a store notification.
///
/// Keys are Reminders' UUIDs (remctl `objectUUID` = EventKit identifiers). remctl's numeric ids are only
/// used inside one snapshot, to resolve parents and sections, and are never sent.
///
/// Config: ~/Library/Application Support/FulcrumBridge/daybook.json (see `MirrorConfig`). Without it the
/// mirror stays off and the bridge works as before.
struct MirrorConfig: Codable {
	var daybookUrl: String
	var token: String
	var remctlPath: String?
	/// Lists (by UUID) never sent to Daybook, e.g. work lists that shouldn't reach the server.
	var excludeListUUIDs: [String]?
	var fullSyncMinutes: Int?

	static var url: URL {
		FileManager.default.homeDirectoryForCurrentUser
			.appendingPathComponent("Library/Application Support/FulcrumBridge/daybook.json")
	}

	static func load() -> MirrorConfig? {
		guard let data = try? Data(contentsOf: url) else { return nil }
		return try? JSONDecoder().decode(MirrorConfig.self, from: data)
	}
}

struct MirrorStatus: Codable {
	var enabled: Bool
	var running: Bool
	var lastAttempt: String?
	var lastSuccess: String?
	var ok: Bool?
	var error: String?
	var lastDurationMs: Int?
	var counts: [String: Int]?
}

struct MirrorError: Error, CustomStringConvertible {
	let description: String
}

actor RemindersMirror {
	private let bridge: EventKitBridge
	private var config: MirrorConfig?
	private var loop: Task<Void, Never>?
	/// The sync loop while one is under way (nil when idle). Callers that arrive meanwhile join it.
	private var inflight: Task<Void, Never>?
	/// Set by a `syncNow()` that arrived during a sync: that sync's snapshot may predate the change which
	/// prompted the call, so one more full sync runs once it finishes.
	private var rerunRequested = false
	private var syncedRevision: UInt64?
	private var lastFull = Date.distantPast
	private var status = MirrorStatus(enabled: false, running: false)
	/// remctl's numeric id per reminder UUID, from the last sync. remctl's write commands only take numeric
	/// ids, which are never stored anywhere else (UUIDs are the join key).
	private var numericIdByUUID: [String: Int] = [:]

	init(bridge: EventKitBridge) {
		self.bridge = bridge
	}

	func currentStatus() -> MirrorStatus { status }

	func start() {
		loop?.cancel()
		config = MirrorConfig.load()
		status.enabled = config != nil
		guard config != nil else {
			print("Reminders mirror: off (no \(MirrorConfig.url.path))")
			return
		}
		loop = Task { [weak self] in
			try? await Task.sleep(nanoseconds: 5_000_000_000)
			while !Task.isCancelled {
				await self?.tick()
				try? await Task.sleep(nanoseconds: 5_000_000_000)
			}
		}
	}

	func stop() {
		loop?.cancel()
		loop = nil
	}

	/// Sync when the store changed since the last sync (after a short settle), or when the periodic full
	/// sync is due.
	private func tick() async {
		guard let config, inflight == nil else { return }
		let rev = bridge.currentRevision()
		let periodic = Date().timeIntervalSince(lastFull) > Double(max(config.fullSyncMinutes ?? 15, 1)) * 60
		guard periodic || rev != syncedRevision else { return }
		if !periodic {
			// Let a burst of changes (a sync from iCloud, a multi-field edit) land before reading.
			try? await Task.sleep(nanoseconds: 3_000_000_000)
		}
		_ = await syncNow()
	}

	/// Runs a full sync now and returns the status after it, so the caller's change is in Daybook when this
	/// returns. If a sync is already running (a periodic one can take many seconds) its snapshot may have been
	/// read before that change, so this asks for one more pass instead of returning early, and waits for it.
	/// Any number of callers during a run share that single extra pass.
	@discardableResult
	func syncNow() async -> MirrorStatus {
		guard config != nil else { return status }
		if let running = inflight {
			rerunRequested = true
			await running.value
			return status
		}
		let task = Task { await self.syncUntilQuiet() }
		inflight = task
		await task.value
		return status
	}

	/// One sync, then another while callers keep asking for one that started after their change.
	private func syncUntilQuiet() async {
		defer { inflight = nil }
		repeat {
			rerunRequested = false
			guard let config else { return }
			status.running = true
			let started = Date()
			let rev = bridge.currentRevision()
			status.lastAttempt = Self.iso.string(from: started)
			await runSync(config: config, started: started, rev: rev)
			status.running = false
		} while rerunRequested
	}

	private func runSync(config: MirrorConfig, started: Date, rev: UInt64) async {
		do {
			let snapshot = try await buildSnapshot(config: config)
			let reply = try await post(config: config, body: snapshot)
			syncedRevision = rev
			lastFull = Date()
			status.ok = true
			status.error = nil
			status.lastSuccess = Self.iso.string(from: Date())
			status.lastDurationMs = Int(Date().timeIntervalSince(started) * 1000)
			status.counts = reply
		} catch {
			let message = (error as? MirrorError)?.description ?? error.localizedDescription
			status.ok = false
			status.error = message
			status.lastDurationMs = Int(Date().timeIntervalSince(started) * 1000)
			// Don't retry a failing sync every 5 s; try again at the next change or periodic sync.
			syncedRevision = rev
			lastFull = Date()
			print("Reminders mirror: sync failed: \(message)")
			try? await postFailure(config: config, message: message)
		}
	}

	// MARK: - Reading Reminders

	private func buildSnapshot(config: MirrorConfig) async throws -> [String: Any] {
		let remctl = config.remctlPath
			?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("bin/remctl").path
		let excluded = Set(config.excludeListUUIDs ?? [])
		let t0 = Date()

		// Lists and groups: `lists` is a tree (groups with children), and the only call that has groups.
		guard let tree = try runJSON(remctl, ["lists", "--json"]) as? [[String: Any]] else {
			throw MirrorError(description: "remctl lists: unexpected output")
		}
		var lists: [[String: Any]] = []
		var listUUIDByNumber: [Int: String] = [:]
		// remctl lists a grouped list twice: inside its group and again at the top level. Learn each list's
		// group first, then emit every list once.
		var groupOf: [String: String] = [:]
		for l in tree where (l["isGroup"] as? Bool) == true {
			guard let g = l["objectUUID"] as? String else { continue }
			for child in (l["children"] as? [[String: Any]]) ?? [] {
				if let c = child["objectUUID"] as? String { groupOf[c] = g }
			}
		}
		var seen = Set<String>()
		func addList(_ l: [String: Any], group: String?) {
			guard let uuid = l["objectUUID"] as? String, seen.insert(uuid).inserted else { return }
			if let n = l["id"] as? Int { listUUIDByNumber[n] = uuid }
			let isGroup = (l["isGroup"] as? Bool) ?? false
			let group = group ?? groupOf[uuid].flatMap { excluded.contains($0) ? nil : $0 }
			if !excluded.contains(uuid) {
				let badge = l["badge"] as? [String: Any]
				lists.append(compact([
					"uuid": uuid,
					"kind": isGroup ? "group" : "list",
					"group_uuid": group,
					"title": l["title"] as? String ?? "",
					"color": (l["color"] as? [String: Any])?["hex"] as? String,
					"symbol": (badge?["symbol"] as? String) ?? (l["badgeEmblem"] as? String),
					"shared": ((l["sharingStatus"] as? Int) ?? 0) != 0,
					"is_groceries": (l["isGroceries"] as? Bool) ?? false,
					"position": lists.count,
				]))
			}
			for child in (l["children"] as? [[String: Any]]) ?? [] {
				addList(child, group: isGroup && !excluded.contains(uuid) ? uuid : nil)
			}
		}
		for l in tree { addList(l, group: nil) }

		// Reminders and sections: the workspace query returns everything (completed too) with UUIDs, sections
		// and parents, 500 at a time, in Reminders' manual order.
		var items: [[String: Any]] = []
		var rawSections: [[String: Any]] = []
		var offset = 0
		while true {
			let request = #"{"operation":"query","view":"all","includeCompleted":true,"sort":"manual","limit":500,"offset":\#(offset)}"#
			guard let page = try runJSON(remctl, ["workspace", "--request", request, "--json"]) as? [String: Any],
				let pageItems = page["items"] as? [[String: Any]]
			else { throw MirrorError(description: "remctl workspace: unexpected output") }
			if offset == 0 { rawSections = (page["sections"] as? [[String: Any]]) ?? [] }
			items.append(contentsOf: pageItems)
			guard let next = page["nextOffset"] as? Int, next > offset, !pageItems.isEmpty else { break }
			offset = next
		}
		let tRemctl = Date()

		// Sections, keyed by (list, title) so items (which name their section) can find the UUID.
		var sections: [[String: Any]] = []
		var sectionUUID: [String: String] = [:]
		var sectionPosition: [String: Int] = [:]
		for s in rawSections {
			guard let uuid = s["objectUUID"] as? String, let n = s["listId"] as? Int,
				let listUUID = listUUIDByNumber[n], !excluded.contains(listUUID)
			else { continue }
			let title = s["title"] as? String ?? ""
			let pos = sectionPosition[listUUID, default: 0]
			sectionPosition[listUUID] = pos + 1
			sectionUUID[listUUID + "\u{0}" + title] = uuid
			sections.append(["uuid": uuid, "list_uuid": listUUID, "title": title, "position": pos])
		}

		// EventKit's lastModified (remctl doesn't report one). Best effort: a failure here isn't fatal.
		var modified: [String: String] = [:]
		if let ek = try? await bridge.reminders() {
			for r in ek { if let m = r.lastModified { modified[r.id] = m } }
		}

		var uuidByNumber: [Int: String] = [:]
		for it in items {
			if let n = it["id"] as? Int, let u = it["objectUUID"] as? String { uuidByNumber[n] = u }
		}
		numericIdByUUID = Dictionary(uuidByNumber.map { ($0.value, $0.key) }, uniquingKeysWith: { a, _ in a })
		var reminders: [[String: Any]] = []
		var positionInList: [String: Int] = [:]
		for it in items {
			guard let uuid = it["objectUUID"] as? String, let listUUID = it["listUUID"] as? String,
				!excluded.contains(listUUID)
			else { continue }
			let pos = positionInList[listUUID, default: 0]
			positionInList[listUUID] = pos + 1
			let allDay = (it["allDay"] as? Bool) ?? false
			var dueAt: String?
			var dueDate: String?
			if let due = it["dueDate"] as? String {
				dueDate = String(due.prefix(10))
				if !allDay { dueAt = Self.localToISO(due) }
			}
			let priority = it["priority"] as? String
			var extra: [String: Any] = [:]
			for key in ["earlyReminders", "assignment", "messagingContact", "location", "displayDate"] {
				if let v = it[key], !(v is NSNull) { extra[key] = v }
			}
			if let atts = it["attachments"] as? [[String: Any]], !atts.isEmpty {
				// Names and types only: paths point into this Mac's Reminders container.
				extra["attachments"] = atts.map { compact(["filename": $0["filename"], "type": $0["type"], "uti": $0["uti"]]) }
			}
			reminders.append(compact([
				"uuid": uuid,
				"list_uuid": listUUID,
				"section_uuid": (it["section"] as? String).flatMap { sectionUUID[listUUID + "\u{0}" + $0] },
				"parent_uuid": (it["parentID"] as? Int).flatMap { uuidByNumber[$0] },
				"title": it["title"] as? String ?? "",
				"notes": it["notes"] as? String,
				"url": it["url"] as? String,
				"tags": (it["tags"] as? [String]) ?? [],
				"priority": (priority == "none" ? nil : priority),
				"flagged": (it["flagged"] as? Bool) ?? false,
				"urgent": (it["urgent"] as? Bool) ?? false,
				"completed": (it["completed"] as? Bool) ?? false,
				"completed_at": (it["completionDate"] as? String).flatMap(Self.localToISO),
				"due_at": dueAt,
				"due_date": dueDate,
				"all_day": allDay,
				"recurrence": it["recurrence"] as? [String: Any],
				"position": pos,
				"extra": extra,
				"created_at": (it["createdDate"] as? String).flatMap(Self.localToISO),
				"modified_at": modified[uuid],
			]))
		}

		return [
			"device": Host.current().localizedName ?? "Mac",
			"detail": [
				"helper": "FulcrumBridge",
				"remctl_ms": Int(tRemctl.timeIntervalSince(t0) * 1000),
				"build_ms": Int(Date().timeIntervalSince(t0) * 1000),
				"excluded_lists": excluded.count,
			],
			"lists": lists,
			"sections": sections,
			"reminders": reminders,
		]
	}

	// MARK: - Writes through remctl

	private var remctlPath: String {
		config?.remctlPath
			?? FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("bin/remctl").path
	}

	/// remctl's numeric id for a reminder UUID: from the last sync, else from a fresh workspace read.
	private func numericId(for uuid: String) throws -> Int {
		if let n = numericIdByUUID[uuid] { return n }
		var offset = 0
		while true {
			let request = #"{"operation":"query","view":"all","includeCompleted":true,"sort":"manual","limit":500,"offset":\#(offset)}"#
			guard let page = try runJSON(remctlPath, ["workspace", "--request", request, "--json"]) as? [String: Any],
				let pageItems = page["items"] as? [[String: Any]]
			else { throw MirrorError(description: "remctl workspace: unexpected output") }
			for it in pageItems {
				if let n = it["id"] as? Int, let u = it["objectUUID"] as? String { numericIdByUUID[u] = n }
			}
			if let n = numericIdByUUID[uuid] { return n }
			guard let next = page["nextOffset"] as? Int, next > offset, !pageItems.isEmpty else { break }
			offset = next
		}
		throw MirrorError(description: "reminder not found: \(uuid)")
	}

	/// Moves a reminder into a section of its list (by section UUID), into a new section of that name, or
	/// out of any section (both nil). Then syncs the mirror so readers see it right away.
	func setSection(reminderUUID: String, sectionUUID: String?, newSection: String?) async throws {
		let n = try numericId(for: reminderUUID)
		var args = ["edit", String(n), "--private"]
		if let s = sectionUUID, !s.isEmpty {
			args += ["--section-id", s]
		} else if let name = newSection?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty {
			args += ["--new-section", name]
		} else {
			args.append("--no-section")
		}
		_ = try runCLI(remctlPath, args)
		await syncNow()
	}

	/// Adds a subtask under a reminder. Through remctl (private API): EventKit can't set a parent.
	func addSubtask(reminderUUID: String, title: String, due: String?) async throws {
		let t = title.trimmingCharacters(in: .whitespacesAndNewlines)
		guard !t.isEmpty else { throw MirrorError(description: "subtask title is required") }
		let n = try numericId(for: reminderUUID)
		var spec: [String: Any] = ["title": t]
		if let d = due?.trimmingCharacters(in: .whitespacesAndNewlines), !d.isEmpty { spec["due"] = d }
		let data = try JSONSerialization.data(withJSONObject: spec)
		let json = String(data: data, encoding: .utf8) ?? "{\"title\":\"\(t)\"}"
		_ = try runCLI(remctlPath, ["edit", String(n), "--private", "--subtask", json])
		await syncNow()
	}

	/// Puts a list (by name) into a Reminders group, creating the group if it doesn't exist. Through
	/// remctl (private API): EventKit has no groups. Returns the group's title.
	func ensureListInGroup(group: String, listName: String) async throws {
		let groupName = group.trimmingCharacters(in: .whitespacesAndNewlines)
		let list = listName.trimmingCharacters(in: .whitespacesAndNewlines)
		guard !groupName.isEmpty, !list.isEmpty else { throw MirrorError(description: "group and list names are required") }
		let raw = try runJSON(remctlPath, ["groups", "--json"])
		let groups = raw as? [[String: Any]] ?? []
		let existing = groups.first {
			(($0["title"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
				.caseInsensitiveCompare(groupName) == .orderedSame
		}
		if let existing, let gid = existing["id"] as? Int {
			let children = existing["children"] as? [[String: Any]] ?? []
			let already = children.contains {
				((($0["title"] as? String) ?? "").caseInsensitiveCompare(list)) == .orderedSame
			}
			if !already {
				_ = try runCLI(remctlPath, ["group-edit", "--group-id", String(gid), "--add-list", list, "--private", "--json"])
			}
		} else {
			_ = try runCLI(remctlPath, ["group-create", groupName, "--add-list", list, "--private", "--json"])
		}
		await syncNow()
	}

	/// Delete a reminder (and its subtasks) into Reminders' Recently Deleted, where it can be restored
	/// for 30 days. EventKit's remove deletes for good, so this goes through remctl like the other writes
	/// that need Reminders' own behavior.
	func trash(reminderUUID: String) async throws {
		let n = try numericId(for: reminderUUID)
		_ = try runCLI(remctlPath, ["delete", String(n), "--force", "--json"])
		await syncNow()
	}

	// MARK: - Daybook

	private func post(config: MirrorConfig, body: [String: Any]) async throws -> [String: Int] {
		let data = try await send(config: config, body: body)
		var counts: [String: Int] = [:]
		if let obj = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
			for key in ["lists", "sections", "reminders"] { counts[key] = obj[key] as? Int }
			if let changed = obj["changed"] as? [String: Int] { counts["changed"] = changed["reminders"] }
			if let deleted = obj["deleted"] as? [String: Int] { counts["deleted"] = deleted["reminders"] }
		}
		return counts
	}

	private func postFailure(config: MirrorConfig, message: String) async throws {
		_ = try await send(config: config, body: ["error": String(message.prefix(1900)), "device": Host.current().localizedName ?? "Mac"])
	}

	private func send(config: MirrorConfig, body: [String: Any]) async throws -> Data {
		let base = config.daybookUrl.trimmingCharacters(in: CharacterSet(charactersIn: "/ "))
		guard let url = URL(string: base + "/v1/reminders/sync") else {
			throw MirrorError(description: "bad daybookUrl in \(MirrorConfig.url.path)")
		}
		var req = URLRequest(url: url, timeoutInterval: 60)
		req.httpMethod = "POST"
		req.setValue("application/json", forHTTPHeaderField: "Content-Type")
		req.setValue("Bearer \(config.token)", forHTTPHeaderField: "Authorization")
		req.httpBody = try JSONSerialization.data(withJSONObject: body)
		let (data, response) = try await URLSession.shared.data(for: req)
		let code = (response as? HTTPURLResponse)?.statusCode ?? 0
		guard (200..<300).contains(code) else {
			let text = String(data: data, encoding: .utf8) ?? ""
			throw MirrorError(description: "Daybook HTTP \(code): \(text.prefix(300))")
		}
		return data
	}

	// MARK: - Helpers

	private func runJSON(_ exe: String, _ args: [String]) throws -> Any {
		let data = try runCLI(exe, args)
		do {
			return try JSONSerialization.jsonObject(with: data)
		} catch {
			throw MirrorError(description: "remctl \(args.first ?? ""): output isn't JSON")
		}
	}

	/// Runs remctl and returns its stdout; throws with stderr on a non-zero exit.
	private func runCLI(_ exe: String, _ args: [String]) throws -> Data {
		let process = Process()
		process.executableURL = URL(fileURLWithPath: exe)
		process.arguments = args
		// Run from a neutral directory: remctl is a script, and its interpreter shouldn't pick up files
		// from whatever directory the bridge happened to start in.
		process.currentDirectoryURL = URL(fileURLWithPath: NSTemporaryDirectory())
		let out = Pipe()
		let err = Pipe()
		process.standardOutput = out
		process.standardError = err
		do {
			try process.run()
		} catch {
			throw MirrorError(description: "can't run remctl at \(exe): \(error.localizedDescription)")
		}
		// Read before waiting: a full pipe would otherwise block remctl forever.
		let data = out.fileHandleForReading.readDataToEndOfFile()
		let errData = err.fileHandleForReading.readDataToEndOfFile()
		process.waitUntilExit()
		guard process.terminationStatus == 0 else {
			let msg = String(data: errData, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
			throw MirrorError(description: "remctl \(args.first ?? "") exit \(process.terminationStatus): \(msg.prefix(300))")
		}
		return data
	}

	private func compact(_ dict: [String: Any?]) -> [String: Any] {
		dict.compactMapValues { $0 }
	}

	private static let iso: ISO8601DateFormatter = {
		let f = ISO8601DateFormatter()
		f.formatOptions = [.withInternetDateTime]
		return f
	}()

	private static let localParsers: [DateFormatter] = ["yyyy-MM-dd'T'HH:mm:ss.SSSSSS", "yyyy-MM-dd'T'HH:mm:ss"].map {
		let f = DateFormatter()
		f.locale = Locale(identifier: "en_US_POSIX")
		f.timeZone = TimeZone.current
		f.dateFormat = $0
		return f
	}

	/// remctl reports local wall-clock times without an offset; Daybook stores instants.
	static func localToISO(_ s: String) -> String? {
		for f in localParsers {
			if let d = f.date(from: s) { return iso.string(from: d) }
		}
		return nil
	}
}
