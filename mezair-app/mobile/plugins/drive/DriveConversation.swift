import Foundation

// Pure dialogue state. Recognition and the transport never execute arbitrary text.
struct DriveConversation {
  enum Question { case overview, running, pending, blocked, desktop }
  enum Action {
    case speak(String), status(Question), dictate(String?), save(String, UUID), end
  }
  private enum Mode {
    case ready, collecting, confirm(String, UUID, Date)
  }
  private var mode = Mode.ready
  private var clarified = false
  private var last: String?
  private let alias: String
  private let notes: Bool

  init(alias: String, notes: Bool) {
    self.alias = alias.isEmpty ? "Workspace" : alias
    self.notes = notes
  }

  mutating func answer(_ text: String) -> Action {
    last = text
    return .speak(text)
  }

  mutating func understand(_ raw: String, now: Date = Date()) -> Action {
    let text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
    let command = text.lowercased().trimmingCharacters(in: .punctuationCharacters.union(.whitespaces))
    let words = Set(command.split { !$0.isLetter }.map(String.init))
    func mentions(_ values: String...) -> Bool { !words.isDisjoint(with: values) }
    func after(_ prefix: String) -> String? {
      guard let match = text.range(of: prefix, options: [.anchored, .caseInsensitive, .regularExpression]) else { return nil }
      return String(text[match.upperBound...]).trimmingCharacters(in: .whitespacesAndNewlines)
    }
    if ["stop", "end", "end conversation", "goodbye", "cancel", "discard", "discard it", "never mind", "nevermind"].contains(command) {
      self = DriveConversation(alias: alias, notes: notes)
      return .end
    }
    if case let .confirm(body, id, expiry) = mode {
      guard now < expiry else {
        mode = .ready
        return answer("That draft expired. Please start again.")
      }
      if command == "save it" || command == "save note" {
        mode = .ready
        last = nil
        return .save(body, id)
      }
      if let correction = after(#"^(?:replace (?:that|it) with|change (?:that|it) to|correction)[\s,:.]+"#) {
        return draft(correction, now)
      }
      if command == "repeat" { return .speak(readBack(body)) }
      return clarify("Say save it, replace that with a new note, or cancel.")
    }
    if command == "save it" || command == "save note" {
      return answer("There’s no note to save.")
    }
    if case .collecting = mode {
      if command.isEmpty || ["yes","no"].contains(command) { return clarify("What should the note say?") }
      return draft(text, now)
    }
    if ["repeat", "say that again"].contains(command), let last { return .speak(last) }
    if ["shorter", "short version"].contains(command), let last {
      return .speak(String(last.prefix { $0 != "." && $0 != "?" }) + ".")
    }
    if let content = after(#"^(?:please )?(?:take|make|save|write|capture|leave|add) (?:a )?note\b[\s,:.!-]*"#) {
      guard notes else { return answer("Note capture is off. You can enable it when parked.") }
      clarified = false
      return .dictate(content.isEmpty ? nil : content)
    }
    if mentions("remind", "reminder", "alarm") { return answer("I can’t set reminders. Say take a note instead.") }
    if mentions("approve", "reject", "deny", "decline", "deploy", "interrupt", "pause", "resume", "run", "execute", "handover", "delete", "merge", "stop") {
      return answer("Review that on your Mac." + (notes ? " I can take a note for you." : ""))
    }
    let question: Question
    if mentions("desktop", "mac") { question = .desktop }
    else if mentions("blocked", "waiting", "stuck") { question = .blocked }
    else if mentions("pending", "requests", "reviews", "approvals") { question = .pending }
    else if mentions("running", "working", "active") { question = .running }
    else if mentions("attention", "progress", "status", "update", "sessions", "happening", "going", "needs") {
      question = .overview
    } else { return clarify(notes ? "Status update or take a note?" : "Try asking, what needs my attention?") }
    clarified = false
    return .status(question)
  }

  mutating func startNote(_ body: String?, now: Date = Date()) -> Action {
    guard notes else { return .end }
    if let body { return draft(body, now) }
    mode = .collecting
    return answer("What should the note say?")
  }

  private mutating func clarify(_ text: String) -> Action {
    if clarified { return .end }
    clarified = true
    return .speak(text)
  }

  private mutating func draft(_ body: String, _ now: Date) -> Action {
    clarified = false
    last = nil
    guard !body.isEmpty, body.utf16.count <= 240 else {
      mode = .collecting
      return .speak("Please dictate a shorter note.")
    }
    mode = .confirm(body, UUID(), now.addingTimeInterval(30))
    return .speak(readBack(body))
  }

  var confirming: Bool {
    if case .confirm = mode { return true }
    return false
  }

  private func readBack(_ body: String) -> String {
    "\(alias) note. \(body). Say save it, or cancel."
  }
}

struct DriveCounts {
  let running, pending, blocked, desktop: Int
  let canSave: Bool

  init?(_ payload: [String: Any]) {
    guard let running = payload["running"] as? Int, let pending = payload["pending"] as? Int,
          let blocked = payload["blocked"] as? Int, let desktop = payload["desktop"] as? Int,
          let canSave = payload["canSave"] as? Bool, min(running, pending, blocked, desktop) >= 0,
          blocked <= pending, desktop <= pending else { return nil }
    self.running = running
    self.pending = pending
    self.blocked = blocked
    self.desktop = desktop
    self.canSave = canSave
  }

  func reply(_ question: DriveConversation.Question) -> String {
    let active = running == 1 ? "One session is running." : "\(running) sessions are running."
    let review = desktop == 1 ? "One request needs desktop review." : "\(desktop) requests need desktop review."
    let requests = pending == 1 ? "One request is pending." : "\(pending) requests are pending."
    switch question {
    case .overview: return (pending == 0 ? "Nothing needs your attention." : desktop > 0 ? review : requests) + " " + active
    case .running: return active
    case .pending: return requests
    case .desktop: return review
    case .blocked: return (blocked == 1 ? "One session is blocked. " : "\(blocked) sessions are blocked. ") + requests
    }
  }
}
