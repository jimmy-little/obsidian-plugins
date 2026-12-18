import FlyingFox
import Foundation

struct HTTPHandlers {
	let bridge: EventKitBridge
	let mirror: RemindersMirror

	func route(_ request: HTTPRequest) async throws -> HTTPResponse {
		let path = request.path
		let method = request.method.rawValue

		if path == "/health" && method == "GET" {
			let auth = bridge.authorizationStatus()
			let ok = (auth["reminders"] == "fullAccess" || auth["reminders"] == "authorized")
				&& (auth["calendar"] == "fullAccess" || auth["calendar"] == "authorized")
			// Avoid EventKit queries while TCC prompts are outstanding — they can hang the handler.
			let calendarCount: Int
			if ok {
				calendarCount = (try? await bridge.calendars())?.count ?? 0
			} else {
				calendarCount = 0
			}
			return jsonResponse(
				HealthResponse(
					ok: ok,
					status: ok ? "ok" : "needs_permission",
					authorization: auth,
					calendarCount: calendarCount,
					remindersRevision: bridge.currentRevision(),
					mirror: await mirror.currentStatus()
				)
			)
		}

		// Reminders → Daybook mirror (RemindersMirror.swift).
		if path == "/mirror/status" && method == "GET" {
			return jsonResponse(await mirror.currentStatus())
		}
		if path == "/groups/ensure" && method == "POST" {
			// {"group": name, "list": listName}: create the group if missing and put the list in it.
			let body = try await readJsonBody(request)
			guard let group = emptyToNil(body["group"] as? String), let list = emptyToNil(body["list"] as? String) else {
				return HTTPResponse(statusCode: .badRequest, body: Data("Missing group or list".utf8))
			}
			try await mirror.ensureListInGroup(group: group, listName: list)
			return HTTPResponse(statusCode: .noContent)
		}
		if path == "/mirror/sync" && method == "POST" {
			return jsonResponse(await mirror.syncNow())
		}

		do {
			return try await remindersAndCalendarRoute(path: path, method: method, request: request)
		} catch let error as EventKitNotFoundError {
			return HTTPResponse(statusCode: .notFound, body: Data(error.message.utf8))
		}
	}

	private func remindersAndCalendarRoute(
		path: String,
		method: String,
		request: HTTPRequest
	) async throws -> HTTPResponse {
		if path == "/lists" && method == "GET" {
			return jsonResponse(["lists": try await bridge.lists()])
		}

		if path == "/lists" && method == "POST" {
			let body = try await readJsonBody(request)
			let name = (body["name"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
			guard !name.isEmpty else {
				return HTTPResponse(statusCode: .badRequest, body: Data("Missing list name".utf8))
			}
			let listId = try await bridge.createList(name: name)
			if let colorBody = body["color"] as? [String: Any] {
				try? await bridge.editList(id: listId, body: colorBody)
			} else if body["color"] != nil {
				try? await bridge.editList(id: listId, body: body)
			}
			return jsonResponse(["listId": listId, "id": listId])
		}

		if path.hasPrefix("/lists/") && method == "PATCH" {
			let parts = path.split(separator: "/").map(String.init)
			guard parts.count >= 2 else {
				return HTTPResponse(statusCode: .badRequest, body: Data("Missing list id".utf8))
			}
			let id = decodePathId(parts[1])
			guard !id.isEmpty else {
				return HTTPResponse(statusCode: .badRequest, body: Data("Missing list id".utf8))
			}
			let body = try await readJsonBody(request)
			try await bridge.editList(id: id, body: body)
			return HTTPResponse(statusCode: .noContent)
		}

		if path == "/reminders/revision" && method == "GET" {
			return jsonResponse(["revision": bridge.currentRevision()])
		}

		if path == "/reminders" && method == "GET" {
			var listIds: [String] = []
			if let csv = emptyToNil(request.query["listIds"]) {
				listIds = csv.split(separator: ",").map {
					String($0).trimmingCharacters(in: .whitespacesAndNewlines)
				}.filter { !$0.isEmpty }
			}
			listIds.append(contentsOf: request.query.filter { $0.name == "listId" }.map(\.value))
			let inbox = boolQuery(request.query["inbox"]) ?? false
			let reminders = try await bridge.reminders(listIds: listIds, inbox: inbox)
			return jsonResponse(["reminders": reminders])
		}

		if path == "/reminders" && method == "POST" {
			let body = try await readJsonBody(request)
			let id = try await bridge.createReminder(body: body)
			return jsonResponse(["id": id])
		}

		if path == "/calendars" && method == "GET" {
			return jsonResponse(["calendars": try await bridge.calendars()])
		}

		if path == "/events" && method == "GET" {
			let fromStr = request.query["from"] ?? ""
			let toStr = request.query["to"] ?? ""
			let from = parseLocalDay(fromStr) ?? Date()
			let toStart = parseLocalDay(toStr) ?? from
			// EventKit end is exclusive; include the whole local `to` day.
			let to = Calendar.current.date(byAdding: .day, value: 1, to: toStart)
				?? toStart.addingTimeInterval(86400)
			var calIds = request.query.filter { $0.name == "calendarId" }.map(\.value)
			if calIds.isEmpty, let csv = request.query["calendarIds"], !csv.isEmpty {
				calIds = csv.split(separator: ",").map { String($0).trimmingCharacters(in: .whitespaces) }
			}
			let events = try await bridge.events(from: from, to: to, calendarIds: calIds)
			return jsonResponse(["events": events])
		}

		if path.hasPrefix("/reminders/") {
			let parts = path.split(separator: "/").map(String.init)
			guard parts.count >= 2 else {
				return HTTPResponse(statusCode: .badRequest, body: Data("Invalid reminder id".utf8))
			}
			let id = decodePathId(parts[1])
			guard !id.isEmpty else {
				return HTTPResponse(statusCode: .badRequest, body: Data("Invalid reminder id".utf8))
			}
			let action = parts.count > 2 ? parts[2] : ""
			if method == "GET" && action.isEmpty {
				return jsonResponse(try await bridge.reminder(id: id))
			}
			if method == "POST" && action == "complete" {
				try await bridge.complete(id: id, done: true)
				return HTTPResponse(statusCode: .noContent)
			}
			if method == "POST" && action == "reopen" {
				try await bridge.complete(id: id, done: false)
				return HTTPResponse(statusCode: .noContent)
			}
			if method == "POST" && action == "section" {
				// {"sectionId": uuid} | {"newSection": name} | {} (no section). Through remctl (private API).
				let body = try await readJsonBody(request)
				try await mirror.setSection(
					reminderUUID: id,
					sectionUUID: body["sectionId"] as? String,
					newSection: body["newSection"] as? String,
				)
				return HTTPResponse(statusCode: .noContent)
			}
			if method == "POST" && action == "subtask" {
				// {"title": string, "due"?: string}. Through remctl (private API).
				let body = try await readJsonBody(request)
				try await mirror.addSubtask(
					reminderUUID: id,
					title: (body["title"] as? String) ?? "",
					due: body["due"] as? String,
				)
				return HTTPResponse(statusCode: .noContent)
			}
			if method == "POST" && action == "trash" {
				// To Recently Deleted (restorable), not EventKit's permanent delete. Syncs the mirror.
				try await mirror.trash(reminderUUID: id)
				return HTTPResponse(statusCode: .noContent)
			}
			if method == "DELETE" && action.isEmpty {
				try await bridge.deleteReminder(id: id)
				return HTTPResponse(statusCode: .noContent)
			}
			if method == "PATCH" && action.isEmpty {
				let body = try await readJsonBody(request)
				try await bridge.editReminder(id: id, body: body)
				return HTTPResponse(statusCode: .noContent)
			}
		}

		return HTTPResponse(statusCode: .notFound, body: Data("Not found".utf8))
	}

	private func decodePathId(_ raw: String) -> String {
		raw.removingPercentEncoding ?? raw
	}

	private func emptyToNil(_ value: String?) -> String? {
		let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
		return trimmed.isEmpty ? nil : trimmed
	}

	private func boolQuery(_ value: String?) -> Bool? {
		guard let value else { return nil }
		switch value.lowercased() {
		case "1", "true", "yes": return true
		case "0", "false", "no": return false
		default: return nil
		}
	}

	private func parseLocalDay(_ s: String) -> Date? {
		let parts = s.prefix(10).split(separator: "-").compactMap { Int($0) }
		guard parts.count == 3 else { return nil }
		return Calendar.current.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
	}

	private func jsonResponse<T: Encodable>(_ value: T) -> HTTPResponse {
		let data = (try? JSONEncoder().encode(value)) ?? Data("{}".utf8)
		return HTTPResponse(
			statusCode: .ok,
			headers: [.contentType: "application/json"],
			body: data
		)
	}

	private func readJsonBody(_ request: HTTPRequest) async throws -> [String: Any] {
		let body = try await request.bodyData
		let obj = try JSONSerialization.jsonObject(with: body)
		return obj as? [String: Any] ?? [:]
	}
}
