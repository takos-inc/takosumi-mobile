import Foundation

/// Device-local shortcut identity. Web content never receives this record or
/// chooses a URL/profile; the native Web home supplies those at enrollment.
struct AppScreenHomeShortcut: Codable {
    let id: String
    let root: String
    let key: String
    let profile: String
    let capsule: String
    let screen: String
    let name: String

    var launchURL: URL? {
        guard valid else { return nil }
        var components = URLComponents(string: root)
        components?.percentEncodedPath = "/apps/\(capsule)"
        components?.queryItems = [URLQueryItem(name: "launch", value: screen)]
        return components?.url
    }

    var valid: Bool {
        var request = URLComponents()
        request.scheme = "takosumi"
        request.host = "pin-app"
        request.queryItems = [URLQueryItem(name: "capsule", value: capsule),
                              URLQueryItem(name: "screen", value: screen),
                              URLQueryItem(name: "name", value: name)]
        return UUID(uuidString: id) != nil && AppScreenPolicy.isWebHomeURL(root) &&
        AppScreenPolicy.isWebProfile(profile) &&
        AppScreenPolicy.webHomeKey(root, profile: profile) == key &&
        AppScreenPolicy.homeShortcutEnrollment(
            request.url?.absoluteString ?? "",
            committedPage: root + "apps/" + capsule, homeRoot: root) != nil
    }
}

enum AppScreenHomeShortcutStore {
    static let recordsKey = "com.takosumi.appscreen.home-shortcuts.v1"
    static let pendingKey = "com.takosumi.appscreen.home-shortcut.pending.v1"
    static let notification = Notification.Name("com.takosumi.appscreen.home-shortcut.open")

    private static func records() -> [AppScreenHomeShortcut] {
        guard let data = UserDefaults.standard.data(forKey: recordsKey),
              let decoded = try? JSONDecoder().decode([AppScreenHomeShortcut].self, from: data) else { return [] }
        return decoded.filter(\.valid)
    }

    static func find(_ id: String) -> AppScreenHomeShortcut? {
        records().first { $0.id == id }
    }

    @discardableResult
    static func enroll(root: String, key: String, profile: String, capsule: String,
                       screen: String, name: String) -> AppScreenHomeShortcut? {
        let previous = records().first { $0.key == key && $0.capsule == capsule && $0.screen == screen }
        let record = AppScreenHomeShortcut(id: previous?.id ?? UUID().uuidString, root: root, key: key, profile: profile,
                                           capsule: capsule, screen: screen, name: name)
        guard record.valid else { return nil }
        var all = records().filter { !($0.key == key && $0.capsule == capsule && $0.screen == screen) }
        all.append(record)
        guard all.count <= 100, let data = try? JSONEncoder().encode(all) else { return nil }
        UserDefaults.standard.set(data, forKey: recordsKey)
        return record
    }

    /// A cold launch can reach the plugin after AppIntent.perform(). The
    /// pending value contains only an opaque record ID and expires quickly.
    static func takePending() -> AppScreenHomeShortcut? {
        let defaults = UserDefaults.standard
        let pending = defaults.dictionary(forKey: pendingKey)
        defaults.removeObject(forKey: pendingKey)
        guard let id = pending?["id"] as? String,
              let at = pending?["at"] as? TimeInterval,
              abs(Date().timeIntervalSince1970 - at) <= 60 else { return nil }
        return find(id)
    }

    static func remove(profile: String, key: String) {
        let kept = records().filter { !($0.profile == profile && $0.key == key) }
        if let data = try? JSONEncoder().encode(kept) {
            UserDefaults.standard.set(data, forKey: recordsKey)
        }
    }
}
