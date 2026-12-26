import CarPlay
import UIKit

final class MezairDriveSceneDelegate: UIResponder, CPTemplateApplicationSceneDelegate, CPInterfaceControllerDelegate {
  private var controller: CPInterfaceController?
  private weak var recentList: CPListTemplate?
  private var voice: CPVoiceControlTemplate?
  private var coordinator: DriveVoiceCoordinator?
  private weak var scene: CPTemplateApplicationScene?

  func templateApplicationScene(_ scene: CPTemplateApplicationScene, didConnect controller: CPInterfaceController) {
    MezairAppSceneDelegate.startForCarPlayIfNeeded()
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
    let channel = DriveChannel.shared
    let items: [CPListItem]
    if #available(iOS 26.4, *), let revision = channel.revision, DriveVoiceCoordinator.ready {
      func destination(_ name: String, _ icon: String, _ target: String, _ id: String? = nil) -> CPListItem {
        let item = CPListItem(text: name, detailText: nil, image: UIImage(systemName: icon))
        item.handler = { [weak self] _, done in
          done()
          guard channel.revision == revision else { return }
          self?.start(target: target, workspace: id)
        }
        return item
      }
      let workspaces = channel.settings["workspaces"] as? [[String: String]] ?? []
      let recent = CPListItem(text: "Continue conversation", detailText: nil, image: UIImage(systemName: "clock"))
      recent.handler = { [weak self] _, done in
        done()
        self?.showRecent(revision, workspaces)
      }
      items = (workspaces.isEmpty ? [] : [recent]) + (workspaces.isEmpty || channel.settings["pinned"] as? Bool == true ? [] : [destination("Conductor", "waveform", "conductor")])
        + workspaces.compactMap { row -> CPListItem? in
          guard let id = row["id"], let name = row["name"] else { return nil }
          return destination(name, "folder", "workspace", id)
        } + [destination("Status and notes", "list.bullet", "status")]
    } else {
      let item = CPListItem(text: "Check connection and speech access",
                            detailText: "On your iPhone when parked")
      item.isEnabled = false
      items = [item]
    }
    let list = CPListTemplate(title: "Mezair", sections: [CPListSection(items: items)])
    controller?.setRootTemplate(list, animated: false, completion: nil)
  }

  @available(iOS 26.4, *)
  private func showRecent(_ revision: String, _ workspaces: [[String:String]]) {
    guard let controller, voice == nil, DriveChannel.shared.revision == revision else { return }
    let loading = CPListItem(text: "Loading conversations…", detailText: nil)
    loading.isEnabled = false
    let list = CPListTemplate(title: "Recent conversations", sections: [CPListSection(items: [loading])])
    recentList = list
    controller.pushTemplate(list, animated: true, completion: nil)
    loadRecent(list, revision, workspaces)
  }

  @available(iOS 26.4, *)
  private func loadRecent(_ list: CPListTemplate, _ revision: String, _ workspaces: [[String:String]]) {
    let loading = CPListItem(text: "Loading conversations…", detailText: nil)
    loading.isEnabled = false
    list.updateSections([CPListSection(items: [loading])])
    DriveChannel.shared.send(["recent": true]) { [weak self, weak list] result in
      guard let self, let list, DriveChannel.shared.revision == revision else { return }
      var rows = (result["threads"] as? [[String:String]] ?? []).compactMap { row -> CPListItem? in
        guard let id = row["id"], let ws = row["workspaceId"], let name = workspaces.first(where: { $0["id"] == ws })?["name"] else { return nil }
        let item = CPListItem(text: row["title"], detailText: name)
        item.handler = { [weak self] _, done in
          done()
          guard DriveChannel.shared.revision == revision else { return }
          self?.start(target: "workspace", workspace: ws, thread: id)
        }
        return item
      }
      if rows.isEmpty {
        let failed = result["failure"] != nil
        let empty = CPListItem(text: failed ? "Retry loading conversations" : "No recent conversations",
                               detailText: failed ? "Check your Mezair connection" : nil)
        empty.isEnabled = failed
        if failed {
          empty.handler = { [weak self, weak list] _, done in
            done()
            guard let self, let list, self.recentList === list, DriveChannel.shared.revision == revision else { return }
            self.loadRecent(list, revision, workspaces)
          }
        }
        rows = [empty]
      }
      list.updateSections([CPListSection(items: rows)])
    }
  }

  @available(iOS 26.4, *)
  private func start(target: String, workspace: String?, thread: String? = nil) {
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
      self.coordinator = DriveVoiceCoordinator(sample: false, target: target, workspace: workspace, thread: thread, state: { [weak self] name in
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
    if template === recentList { DriveChannel.shared.cancelRecent() }
    if template === voice { finish(dismiss: false) }
  }

  func sceneWillResignActive(_ scene: UIScene) { finish() }
  func sceneDidEnterBackground(_ scene: UIScene) { finish() }
  func sceneDidBecomeActive(_ scene: UIScene) { if voice == nil { root() } }

  func templateApplicationScene(_ scene: CPTemplateApplicationScene, didDisconnectInterfaceController controller: CPInterfaceController) {
    finish(dismiss: false)
    DriveChannel.shared.cancelRecent()
    NotificationCenter.default.removeObserver(self)
    controller.delegate = nil
    self.controller = nil
    self.scene = nil
  }
}
