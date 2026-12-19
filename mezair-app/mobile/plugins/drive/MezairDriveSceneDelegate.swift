import CarPlay
import UIKit

final class MezairDriveSceneDelegate: UIResponder, CPTemplateApplicationSceneDelegate, CPInterfaceControllerDelegate {
  private var controller: CPInterfaceController?
  private var voice: CPVoiceControlTemplate?
  private var coordinator: DriveVoiceCoordinator?
  private weak var scene: CPTemplateApplicationScene?

  func templateApplicationScene(_ scene: CPTemplateApplicationScene, didConnect controller: CPInterfaceController) {
    self.scene = scene
    self.controller = controller
    controller.delegate = self
    DriveChannel.shared.sample?.end()
    NotificationCenter.default.addObserver(self, selector: #selector(setupChanged), name: DriveChannel.changed, object: nil)
    root()
  }

  @objc private func setupChanged() {
    finish()
    root()
  }

  private func root() {
    let item: CPListItem
    if #available(iOS 26.4, *), DriveChannel.shared.revision != nil, DriveVoiceCoordinator.ready {
      item = CPListItem(text: "Talk to Mezair", detailText: nil, image: UIImage(systemName: "waveform"))
      item.handler = { [weak self] _, done in
        done()
        self?.start()
      }
    } else {
      item = CPListItem(text: "Finish Drive Mode setup", detailText: "On your iPhone when parked")
      item.isEnabled = false
    }
    controller?.setRootTemplate(CPListTemplate(title: "Mezair", sections: [CPListSection(items: [item])]),
                                animated: false, completion: nil)
  }

  @available(iOS 26.4, *)
  private func start() {
    guard let controller, voice == nil, scene?.activationState == .foregroundActive,
          DriveVoiceCoordinator.ready, DriveChannel.shared.revision != nil else { return }
    let stop = CPButton(image: UIImage(systemName: "xmark.circle.fill")!) { [weak self] _ in self?.finish() }
    stop.title = "End"
    let states = ["Listening", "Checking", "Speaking", "Confirming"].map { name in
      let state = CPVoiceControlState(identifier: name, titleVariants: [name],
                                      image: UIImage(systemName: name == "Listening" ? "mic.fill" : "waveform"), repeats: false)
      state.actionButtons = [stop]
      return state
    }
    let template = CPVoiceControlTemplate(voiceControlStates: states)
    voice = template
    controller.presentTemplate(template, animated: true) { [weak self] shown, _ in
      guard let self, self.voice === template else { return }
      guard shown, self.scene?.activationState == .foregroundActive, DriveVoiceCoordinator.ready else {
        self.finish()
        return
      }
      self.coordinator = DriveVoiceCoordinator(sample: false, state: { [weak self] name in
        self?.voice?.activateVoiceControlState(withIdentifier: name)
      }, finished: { [weak self] in self?.finish() })
      self.coordinator?.start()
    }
  }

  private func finish(dismiss: Bool = true) {
    guard let template = voice else { return }
    voice = nil
    coordinator?.end()
    coordinator = nil
    if dismiss && controller?.presentedTemplate === template {
      controller?.dismissTemplate(animated: false, completion: nil)
    }
  }

  func templateWillDisappear(_ template: CPTemplate, animated: Bool) {
    if template === voice { finish(dismiss: false) }
  }

  func sceneWillResignActive(_ scene: UIScene) { finish() }
  func sceneDidEnterBackground(_ scene: UIScene) { finish() }
  func sceneDidBecomeActive(_ scene: UIScene) { if voice == nil { root() } }

  func templateApplicationScene(_ scene: CPTemplateApplicationScene, didDisconnectInterfaceController controller: CPInterfaceController) {
    finish(dismiss: false)
    NotificationCenter.default.removeObserver(self)
    controller.delegate = nil
    self.controller = nil
    self.scene = nil
  }
}
