import AppIntents
import Foundation

#if DEBUG

// Compiled into the generated iOS app target. The plugin and this target share
// only app-container defaults; no URL, profile or credentials enter Shortcuts.
@available(iOS 17.0, *)
private struct SavedTakosumiApp: Codable {
    let id: String
    let root: String
    let key: String
    let profile: String
    let capsule: String
    let screen: String
    let name: String
}

@available(iOS 17.0, *)
private enum SavedTakosumiApps {
    static let recordsKey = "com.takosumi.appscreen.home-shortcuts.v1"
    static let pendingKey = "com.takosumi.appscreen.home-shortcut.pending.v1"
    static let notification = Notification.Name("com.takosumi.appscreen.home-shortcut.open")

    static func all() -> [SavedTakosumiApp] {
        guard let data = UserDefaults.standard.data(forKey: recordsKey),
              let decoded = try? JSONDecoder().decode([SavedTakosumiApp].self, from: data) else { return [] }
        return decoded.filter { UUID(uuidString: $0.id) != nil }
    }

    static func find(_ id: String) -> SavedTakosumiApp? { all().first { $0.id == id } }
}

@available(iOS 17.0, *)
struct TakosumiSavedAppEntity: AppEntity {
    static let typeDisplayRepresentation: TypeDisplayRepresentation = "Takosumi App"
    static let defaultQuery = TakosumiSavedAppQuery()

    let id: String
    let name: String
    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(name)") }
}

@available(iOS 17.0, *)
struct TakosumiSavedAppQuery: EntityQuery {
    func entities(for identifiers: [TakosumiSavedAppEntity.ID]) async throws -> [TakosumiSavedAppEntity] {
        let ids = Set(identifiers)
        return SavedTakosumiApps.all().filter { ids.contains($0.id) }.map {
            TakosumiSavedAppEntity(id: $0.id, name: $0.name)
        }
    }

    func suggestedEntities() async throws -> [TakosumiSavedAppEntity] {
        SavedTakosumiApps.all().map { TakosumiSavedAppEntity(id: $0.id, name: $0.name) }
    }
}

/// The person chooses a saved app in Shortcuts, then can add that Shortcut to
/// their Home screen. OpenIntent foregrounds the owning app before perform.
@available(iOS 17.0, *)
struct OpenTakosumiSavedAppIntent: OpenIntent {
    static let title: LocalizedStringResource = "Open Takosumi App"
    static let description = IntentDescription("Open an app saved from Takosumi Web Home.")

    @Parameter(title: "App") var target: TakosumiSavedAppEntity

    init() {}
    init(target: TakosumiSavedAppEntity) { self.target = target }

    func perform() async throws -> some IntentResult {
        guard SavedTakosumiApps.find(target.id) != nil else {
            throw NSError(domain: "com.takosumi.appscreen", code: 1,
                          userInfo: [NSLocalizedDescriptionKey: "This Takosumi app is no longer saved."])
        }
        UserDefaults.standard.set(["id": target.id, "at": Date().timeIntervalSince1970],
                                  forKey: SavedTakosumiApps.pendingKey)
        NotificationCenter.default.post(name: SavedTakosumiApps.notification, object: nil)
        return .result()
    }
}
#endif
