import Foundation

struct HealthResponse: Codable {
	let ok: Bool
	let status: String
	let authorization: [String: String]
	let calendarCount: Int
	let remindersRevision: UInt64
	let mirror: MirrorStatus?
}

enum HealthClient {
	static func mirrorSummary(_ m: MirrorStatus?) -> String {
		guard let m, m.enabled else { return "Daybook mirror: off (no daybook.json)" }
		if m.running { return "Daybook mirror: syncing…" }
		if m.ok == true {
			let n = m.counts?["reminders"].map { "\($0) reminders" } ?? ""
			return "Daybook mirror: ok \(n) at \(m.lastSuccess ?? "?")"
		}
		if let e = m.error { return "Daybook mirror: FAILED — \(e)" }
		return "Daybook mirror: waiting for first sync"
	}

	static func fetchSummary() async -> String {
		guard let url = URL(string: "http://127.0.0.1:\(BridgeServer.port)/health") else {
			return "Invalid health URL."
		}
		do {
			let (data, response) = try await URLSession.shared.data(from: url)
			guard let http = response as? HTTPURLResponse else {
				return "Unexpected response from bridge."
			}
			guard http.statusCode == 200 else {
				return "HTTP \(http.statusCode) from bridge."
			}
			let health = try JSONDecoder().decode(HealthResponse.self, from: data)
			let rem = health.authorization["reminders"] ?? "?"
			let cal = health.authorization["calendar"] ?? "?"
			let mirrorLine = mirrorSummary(health.mirror)
			return """
			Status: \(health.status) (\(health.ok ? "healthy" : "needs attention"))
			Calendars visible: \(health.calendarCount)
			Reminders revision: \(health.remindersRevision)
			Reminders access: \(rem)
			Calendar access: \(cal)
			\(mirrorLine)
			URL: http://127.0.0.1:\(BridgeServer.port)/health
			"""
		} catch {
			if let err = BridgeServer.shared.lastError, !err.isEmpty {
				return "Bridge not responding.\n\nLast server error:\n\(err)"
			}
			return "Bridge not responding on port \(BridgeServer.port).\n\n\(error.localizedDescription)"
		}
	}
}
