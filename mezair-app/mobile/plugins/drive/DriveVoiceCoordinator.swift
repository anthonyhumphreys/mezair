import AVFoundation
import Speech
import UIKit

@MainActor
final class DriveVoiceCoordinator: NSObject, AVSpeechSynthesizerDelegate {
  private static var recognizer: SFSpeechRecognizer? {
    let locale = Locale.current
    guard #available(iOS 16, *), locale.language.languageCode?.identifier == "en" else { return nil }
    return SFSpeechRecognizer(locale: locale)
  }
  static var ready: Bool {
    guard #available(iOS 26.4, *), AVAudioApplication.shared.recordPermission == .granted,
          SFSpeechRecognizer.authorizationStatus() == .authorized, let recognizer else { return false }
    return recognizer.supportsOnDeviceRecognition && recognizer.isAvailable
  }

  private let conversationID = UUID().uuidString
  private let thread: String?
  private let target: String
  private let workspace: String?
  private var history: [String] = []
  private let sample: Bool
  private let state: (String) -> Void
  private var finished: (() -> Void)?
  private var conversation: DriveConversation
  private let audio = AVAudioSession.sharedInstance()
  private let synth = AVSpeechSynthesizer()
  private var utterance: AVSpeechUtterance?
  private var afterSpeech: (() -> Void)?
  private var engine: AVAudioEngine?
  private var input: SFSpeechAudioBufferRecognitionRequest?
  private var recognition: SFSpeechRecognitionTask?
  private var listener: SFSpeechRecognizer?
  private var audioActive = false
  private var turn = 0
  private var silence: DispatchWorkItem?
  private var cached: (DriveCounts, Date)?
  private var waiting = false

  init(sample: Bool, target: String = "status", workspace: String? = nil, thread: String? = nil, state: @escaping (String) -> Void, finished: @escaping () -> Void) {
    self.thread = thread
    self.target = target
    self.workspace = workspace
    self.sample = sample
    self.state = state
    self.finished = finished
    let settings = DriveChannel.shared.settings
    conversation = DriveConversation(alias: settings["alias"] as? String ?? "",
                                     notes: !sample && settings["notes"] as? Bool == true)
    super.init()
    synth.delegate = self
    synth.usesApplicationAudioSession = true
  }

  func start() {
    let center = NotificationCenter.default
    center.addObserver(self, selector: #selector(interrupted), name: AVAudioSession.interruptionNotification, object: nil)
    center.addObserver(self, selector: #selector(routeChanged), name: AVAudioSession.routeChangeNotification, object: nil)
    center.addObserver(self, selector: #selector(end), name: AVAudioSession.mediaServicesWereResetNotification, object: nil)
    if sample { center.addObserver(self, selector: #selector(end), name: UIApplication.willResignActiveNotification, object: nil) }
    listen()
  }

  @objc private func interrupted(_ notification: Notification) {
    if notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt == AVAudioSession.InterruptionType.began.rawValue {
      end()
    }
  }

  @objc private func routeChanged(_ notification: Notification) {
    guard let reason = notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt else { return }
    // Activating/deactivating duplex audio also posts route configuration changes.
    // Only stop for a lost route, never for our own switch to speech output.
    if reason == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue ||
       reason == AVAudioSession.RouteChangeReason.noSuitableRouteForCategory.rawValue { end() }
  }

  @objc func end() {
    guard let done = finished else { return }
    finished = nil
    turn += 1
    NotificationCenter.default.removeObserver(self)
    DriveChannel.shared.cancel()
    stopInput()
    utterance = nil
    afterSpeech = nil
    synth.stopSpeaking(at: .immediate)
    releaseAudio()
    history.removeAll()
    cached = nil
    conversation = DriveConversation(alias: "", notes: false)
    done()
  }

  private func activate() throws {
    if audioActive { return }
    guard #available(iOS 26.4, *) else { throw CancellationError() }
    try audio.setCategory(.playAndRecord, mode: .voiceChat, options: [.allowBluetoothHFP, .duckOthers])
    try audio.setActive(true)
    audioActive = true
  }

  private func releaseAudio() {
    guard audioActive else { return }
    try? audio.setActive(false, options: .notifyOthersOnDeactivation)
    audioActive = false
  }

  @discardableResult
  private func later(_ seconds: Double, _ work: @escaping (DriveVoiceCoordinator) -> Void) -> DispatchWorkItem {
    let current = turn
    let task = DispatchWorkItem { [weak self] in
      guard let self, self.finished != nil, self.turn == current else { return }
      work(self)
    }
    DispatchQueue.main.asyncAfter(deadline: .now() + seconds, execute: task)
    return task
  }

  // A short, low-level local cue. Start the microphone after playback so
  // neither the cue nor a spoken prompt becomes part of the recognition task.
  private func listen() {
    guard finished != nil, Self.ready, let recognizer = Self.recognizer else { end(); return }
    turn += 1
    state(conversation.confirming ? "Confirming" : "Listening")
    do {
      try activate()
      let engine = AVAudioEngine()
      self.engine = engine
      let player = AVAudioPlayerNode()
      let format = AVAudioFormat(standardFormatWithSampleRate: 24000, channels: 1)!
      guard let cue = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 2400) else { end(); return }
      cue.frameLength = cue.frameCapacity
      for i in 0..<2400 {
        cue.floatChannelData![0][i] = Float(0.08 * sin(Double(i) * .pi / 20) * sin(Double(i) * .pi / 2400))
      }
      engine.attach(player)
      engine.connect(player, to: engine.mainMixerNode, format: format)
      _ = engine.inputNode
      try engine.start()
      player.scheduleBuffer(cue)
      player.play()
      later(0.13) { $0.capture(recognizer) }
    } catch { end() }
  }

  private func capture(_ recognizer: SFSpeechRecognizer) {
    guard let engine, engine.isRunning else { end(); return }
    let request = SFSpeechAudioBufferRecognitionRequest()
    request.requiresOnDeviceRecognition = true
    request.shouldReportPartialResults = true
    let node = engine.inputNode
    let format = node.outputFormat(forBus: 0)
    guard format.sampleRate > 0, format.channelCount > 0 else { end(); return }
    input = request
    listener = recognizer
    node.installTap(onBus: 0, bufferSize: 1024, format: format) { buffer, _ in request.append(buffer) }
    let current = turn
    silence = later(8) { $0.retryRecognition() }
    later(20) { $0.finishInput() }
    recognition = recognizer.recognitionTask(with: request) { [weak self] result, error in
      DispatchQueue.main.async {
        guard let self, self.turn == current, self.finished != nil else { return }
        guard let result, result.isFinal || error == nil else { self.retryRecognition(); return }
        if result.isFinal {
          self.turn += 1
          self.stopInput()
          let words = result.bestTranscription.formattedString
          guard !words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            self.retryRecognition()
            return
          }
          self.retried = false
          if self.target == "status" { self.handle(self.conversation.understand(words)) }
          else { self.ask(words) }
        } else if self.input != nil && !result.bestTranscription.formattedString.isEmpty {
          self.silence?.cancel()
          self.silence = self.later(0.9) { $0.finishInput() }
        }
      }
    }
  }

  private func finishInput() {
    guard let request = input else { return }
    engine?.inputNode.removeTap(onBus: 0)
    engine?.stop()
    input = nil
    request.endAudio()
    later(5) { $0.retryRecognition() }
  }

  private var retried = false
  private func retryRecognition() {
    turn += 1
    stopInput()
    // Never dispatch partial speech or replay an ambiguous command.
    guard !retried else { end(); return }
    retried = true
    speak("I didn’t catch that. Please try again.") { [weak self] in self?.listen() }
  }

  private func stopInput() {
    silence?.cancel()
    silence = nil
    if input != nil { engine?.inputNode.removeTap(onBus: 0) }
    engine?.stop()
    engine = nil
    input?.endAudio()
    input = nil
    recognition?.cancel()
    recognition = nil
    listener = nil
  }

  private func ask(_ words: String) {
    let text = words.trimmingCharacters(in: .whitespacesAndNewlines)
    let command = text.lowercased().trimmingCharacters(in: .punctuationCharacters.union(.whitespaces))
    if command.isEmpty || ["stop", "cancel", "goodbye", "end", "end conversation", "never mind"].contains(command) {
      end()
      return
    }
    if ["repeat", "say that again"].contains(command), let last = history.last {
      handle(.speak(String(last.dropFirst("Mezair: ".count))))
      return
    }
    guard text.utf16.count <= 800 else { handle(.speak("Please ask a shorter question.")); return }
    var turn: [String: Any] = ["target": target, "message": text, "history": history, "conversationId": conversationID]
    if let thread { turn["threadId"] = thread }
    if let workspace { turn["workspaceId"] = workspace }
    request(turn) { owner, result in
      guard let answer = result["answer"] as? String else {
        owner.handle(.speak("I couldn’t confirm the result. Check Mezair before trying again."))
        return
      }
      owner.history = Array((owner.history + ["You: " + text, "Mezair: " + answer]).suffix(6))
      owner.handle(.speak(answer))
    }
  }

  private func handle(_ action: DriveConversation.Action) {
    switch action {
    case .end: end()
    case .speak(let text): speak(text) { [weak self] in self?.listen() }
    case .status(let question): fetch(question, note: nil)
    case .dictate(let body): fetch(nil, note: body)
    case .save(let body, let id):
      request(["body": body, "id": id.uuidString.lowercased(),
               "expiresAt": Int(Date().addingTimeInterval(8).timeIntervalSince1970 * 1000)]) { owner, result in
        let text = result["saved"] as? Bool == true ? "Saved to Workspace Notes." : "I couldn’t confirm that was saved."
        owner.handle(owner.conversation.answer(text))
      }
    }
  }

  private func fetch(_ question: DriveConversation.Question?, note: String?) {
    request([:]) { owner, result in
      let text: String
      if let counts = DriveCounts(result) {
        owner.cached = (counts, Date())
        if let question { text = counts.reply(question) }
        else if counts.canSave { owner.handle(owner.conversation.startNote(note)); return }
        else { text = "This connection can’t save notes." }
      } else if result["failure"] as? String == "offline", let question,
                let (old, time) = owner.cached, (0...60).contains(-time.timeIntervalSinceNow) {
        text = "As of \(Int(-time.timeIntervalSinceNow)) seconds ago. " + old.reply(question)
      } else {
        owner.cached = nil
        text = result["failure"] as? String == "denied" ? "Drive access is unavailable." : "I can’t reach your Mac. Try again later."
      }
      owner.handle(owner.conversation.answer(text))
    }
  }

  private func request(_ payload: [String: Any], receive: @escaping (DriveVoiceCoordinator, [String: Any]) -> Void) {
    state("Checking")
    if sample { releaseAudio() }
    waiting = true
    let current = turn
    let complete: ([String: Any]) -> Void = { [weak self] result in
      guard let self, self.turn == current, self.waiting, self.finished != nil else { return }
      self.waiting = false
      let next = { [weak self] in
        guard let self, self.turn == current, self.finished != nil else { return }
        self.turn += 1
        receive(self, result)
      }
      if self.utterance != nil { self.afterSpeech = next } else { next() }
    }
    later(2) { owner in
      guard owner.waiting else { return }
      owner.speak("Checking your Mac.") { [weak owner] in
        if owner?.sample == true { owner?.releaseAudio() }
        owner?.state("Checking")
      }
    }
    later(payload["message"] == nil ? 8 : 40) { owner in
      guard owner.waiting else { return }
      DriveChannel.shared.cancel()
      complete(["failure": "offline"])
    }
    DriveChannel.shared.send(payload, completion: complete)
  }

  private func speak(_ text: String, then: @escaping () -> Void) {
    guard finished != nil else { return }
    state("Speaking")
    do { try activate() } catch { end(); return }
    let phrase = AVSpeechUtterance(string: text)
    phrase.voice = AVSpeechSynthesisVoice(language: Locale.current.identifier.replacingOccurrences(of: "_", with: "-"))
    utterance = phrase
    afterSpeech = then
    synth.speak(phrase)
    later(35) { [weak phrase] owner in
      guard let phrase, owner.utterance === phrase else { return }
      owner.end()
    }
  }

  nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish phrase: AVSpeechUtterance) {
    let id = ObjectIdentifier(phrase)
    DispatchQueue.main.async { [weak self] in
      guard let self, let current = self.utterance, ObjectIdentifier(current) == id else { return }
      let next = self.afterSpeech
      self.afterSpeech = nil
      self.utterance = nil
      next?()
    }
  }
}
