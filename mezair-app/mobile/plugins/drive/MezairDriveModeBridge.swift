import AVFoundation
import Foundation
import React
import Speech
import UIKit

// One in-flight turn for the whole app. Only the opaque setup revision and
// workspace labels and preferences are persisted here. The companion owns authentication.
@MainActor
final class DriveChannel {
  static let shared = DriveChannel()
  static let changed = Notification.Name("mezair.drive.configured")
  private let key = "mezair.drive.settings.v2"
  private var request: [String: Any]?
  private var completion: (([String: Any]) -> Void)?
  private weak var emitter: MezairDriveModeBridge?
  private(set) var sample: DriveVoiceCoordinator?
  var settings: [String: Any] { UserDefaults.standard.dictionary(forKey: key) ?? [:] }
  var revision: String? { settings["revision"] as? String }

  private init() {
    let legacy = UserDefaults(suiteName: "__MEZAIR_APP_GROUP__")
    legacy?.removeObject(forKey: "mezair.drive.connection.v1")
    legacy?.removeObject(forKey: "mezair.drive.snapshot.v1")
  }

  func configure(_ value: [String: Any]) {
    sample?.end()
    cancel()
    UserDefaults.standard.set(value, forKey: key)
    NotificationCenter.default.post(name: Self.changed, object: nil)
  }

  func attach(_ bridge: MezairDriveModeBridge) {
    emitter = bridge
    if let request, request["body"] == nil, request["message"] == nil { bridge.sendEvent(withName: "DriveTurn", body: request) }
  }

  func detach(_ bridge: MezairDriveModeBridge) {
    guard emitter === bridge else { return }
    emitter = nil
    cancel()
    NotificationCenter.default.post(name: Self.changed, object: nil)
  }

  func send(_ payload: [String: Any], completion: @escaping ([String: Any]) -> Void) {
    guard let revision, request == nil, emitter != nil || (payload["body"] == nil && payload["message"] == nil) else {
      completion(["failure": "unavailable"])
      return
    }
    var event = payload
    event["revision"] = revision
    let id = UUID().uuidString
    event["requestId"] = id
    if payload["recent"] as? Bool == true {
      DispatchQueue.main.asyncAfter(deadline: .now() + 12) { [weak self] in
        guard let self, self.request?["requestId"] as? String == id else { return }
        self.cancelRecent()
      }
    }
    request = event
    self.completion = completion
    emitter?.sendEvent(withName: "DriveTurn", body: event)
  }

  func reply(_ id: String, _ result: [String: Any]) {
    guard request?["requestId"] as? String == id else { return }
    let callback = completion
    request = nil
    completion = nil
    callback?(result)
  }

  func cancelRecent() {
    guard request?["recent"] as? Bool == true else { return }
    let callback = completion
    cancel()
    callback?(["failure":"unavailable"])
  }

  func cancel() {
    if let id = request?["requestId"] as? String {
      emitter?.sendEvent(withName: "DriveTurn", body: ["cancel": id])
    }
    completion = nil
    request = nil
  }

  func trySample(_ resolve: @escaping RCTPromiseResolveBlock) {
    guard revision != nil, DriveVoiceCoordinator.ready, sample == nil,
          !UIApplication.shared.connectedScenes.contains(where: { $0.session.role == .carTemplateApplication }),
          UIApplication.shared.applicationState == .active else { resolve(false); return }
    sample = DriveVoiceCoordinator(sample: true, state: { _ in }, finished: { [weak self] in
      self?.sample = nil
      resolve(true)
    })
    sample?.start()
  }
}

@objc(MezairDriveModeBridge)
final class MezairDriveModeBridge: RCTEventEmitter {
  override static func requiresMainQueueSetup() -> Bool { true }
  override func supportedEvents() -> [String]! { ["DriveTurn"] }
  override func startObserving() {
    DispatchQueue.main.async { DriveChannel.shared.attach(self) }
  }
  override func stopObserving() {
    DispatchQueue.main.async { DriveChannel.shared.detach(self) }
  }

  @objc(prepare:rejecter:)
  func prepare(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      guard #available(iOS 26.4, *), UIApplication.shared.applicationState == .active else {
        resolve("Drive Mode needs iOS 26.4 or later and an unlocked iPhone.")
        return
      }
      AVAudioApplication.requestRecordPermission { allowed in
        guard allowed else { resolve("Allow microphone access in Settings to use Drive Mode."); return }
        SFSpeechRecognizer.requestAuthorization { status in
          DispatchQueue.main.async {
            guard status == .authorized else { resolve("Allow speech recognition in Settings to use Drive Mode."); return }
            NotificationCenter.default.post(name: DriveChannel.changed, object: nil)
            resolve(DriveVoiceCoordinator.ready ? nil : "On-device English recognition is unavailable. Check your language and speech downloads.")
          }
        }
      }
    }
  }

  @objc(configure:resolver:rejecter:)
  func configure(_ settings: [String: Any], resolver resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async {
      DriveChannel.shared.configure(settings)
      resolve(true)
    }
  }

  @objc(reply:result:)
  func reply(_ id: String, result: [String: Any]) {
    DispatchQueue.main.async { DriveChannel.shared.reply(id, result) }
  }

  @objc(sample:rejecter:)
  func sample(_ resolve: @escaping RCTPromiseResolveBlock, rejecter reject: @escaping RCTPromiseRejectBlock) {
    DispatchQueue.main.async { DriveChannel.shared.trySample(resolve) }
  }

  @objc func stopSample() {
    DispatchQueue.main.async { DriveChannel.shared.sample?.end() }
  }
}
