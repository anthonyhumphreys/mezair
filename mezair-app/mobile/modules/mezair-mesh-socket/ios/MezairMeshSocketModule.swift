import ExpoModulesCore
import Foundation

public class MezairMeshSocketModule: Module {
  public func definition() -> ModuleDefinition {
    Name("MezairMeshSocket")

    Class("Socket", MeshSocket.self) {
      StaticFunction("open") { (address: String, subprotocol: String, maxBytes: Int) in
        try MeshSocket(address: address, subprotocol: subprotocol, maxBytes: maxBytes)
      }
      AsyncFunction("receive") { (socket: MeshSocket) async throws -> String in
        guard case .string(let text) = try await socket.task.receive() else {
          throw URLError(.cannotParseResponse)
        }
        return text
      }
      AsyncFunction("send") { (socket: MeshSocket, text: String) async throws in
        try await socket.task.send(.string(text))
      }
      Function("close") { (socket: MeshSocket) in socket.close() }
    }
  }
}

// Keep the upgrade on the route validated by the JS client. No browser
// cookies, ambient credentials or redirects belong to an enrollment session.
private final class SocketPolicy: NSObject, URLSessionWebSocketDelegate {
  let subprotocol: String

  init(_ subprotocol: String) {
    self.subprotocol = subprotocol
  }

  func urlSession(_ session: URLSession, task: URLSessionTask,
                  willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest,
                  completionHandler: @escaping (URLRequest?) -> Void) {
    completionHandler(nil)
  }

  func urlSession(_ session: URLSession, webSocketTask: URLSessionWebSocketTask,
                  didOpenWithProtocol negotiated: String?) {
    if negotiated != subprotocol {
      webSocketTask.cancel(with: .protocolError, reason: nil)
    }
  }
}

private final class MeshSocket: SharedObject {
  private let session: URLSession
  let task: URLSessionWebSocketTask

  init(address: String, subprotocol: String, maxBytes: Int) throws {
    guard let url = URL(string: address), url.scheme == "ws" || url.scheme == "wss",
          url.host != nil, url.user == nil, url.password == nil, url.query == nil,
          url.fragment == nil, url.path == "/api/machine/v2/sessions/socket",
          subprotocol == "mezair.machine.v2", (1...524288).contains(maxBytes) else {
      throw URLError(.badURL)
    }
    let config = URLSessionConfiguration.ephemeral
    config.httpCookieStorage = nil
    config.httpShouldSetCookies = false
    config.urlCredentialStorage = nil
    config.urlCache = nil
    session = URLSession(configuration: config, delegate: SocketPolicy(subprotocol), delegateQueue: nil)
    task = session.webSocketTask(with: url, protocols: [subprotocol])
    task.maximumMessageSize = maxBytes
    super.init()
    task.resume()
  }

  func close() {
    task.cancel(with: .normalClosure, reason: nil)
    session.invalidateAndCancel()
  }

  override func sharedObjectWillRelease() {
    close()
  }
}
