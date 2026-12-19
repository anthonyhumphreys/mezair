import Foundation

@main
struct DriveConversationTests {
  static func main() {
    var conversation = DriveConversation(alias: "Studio", notes: true)
    let now = Date()
    func speak(_ action: DriveConversation.Action) -> String {
      guard case let .speak(text) = action else { fatalError("Unexpected action") }
      return text
    }
    guard case .status(.overview) = conversation.understand("What needs my attention?"),
          case .status(.desktop) = conversation.understand("How many need the desktop?"),
          case .status(.blocked) = conversation.understand("How many are blocked?") else { fatalError() }
    assert(speak(conversation.understand("Approve it")).contains("Mac"))
    guard case .dictate(let note) = conversation.understand("Take a note. Check deploy") else { fatalError() }
    let readBack = speak(conversation.startNote(note, now: now))
    assert(readBack.contains("Studio") && readBack.contains("Check deploy"))
    assert(speak(conversation.understand("Yes")).contains("save it"))
    _ = speak(conversation.understand("Replace that with Review settings"))
    guard case .save("Review settings", _) = conversation.understand("Save it.") else { fatalError() }
    assert(!conversation.confirming)
    _ = speak(conversation.understand("Save it"))
    _ = conversation.startNote("private", now: now)
    assert(speak(conversation.understand("Save note", now: now.addingTimeInterval(31))).contains("expired"))
    _ = conversation.startNote("discard")
    guard case .end = conversation.understand("Cancel") else { fatalError() }
    _ = speak(conversation.understand("Save note"))
    var sample = DriveConversation(alias: "", notes: false)
    assert(speak(sample.understand("Take a note")).contains("off"))
    guard case .end = sample.understand("Stop") else { fatalError() }
    _ = sample.understand("Hmm")
    guard case .end = sample.understand("Hmm") else { fatalError() }
    assert(DriveCounts(["pending": 1, "desktop": 2, "running": 0, "blocked": 1, "canSave": false]) == nil)
    let counts = DriveCounts(["pending": 5, "desktop": 1, "running": 2, "blocked": 3, "canSave": true])!
    assert(counts.reply(.blocked) == "3 sessions are blocked. 5 requests are pending.")
    print("Drive dialogue, confirmations and counts passed")
  }
}
