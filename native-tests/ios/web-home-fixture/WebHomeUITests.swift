import XCTest

private let fixtureBundleIdentifier = "com.takosumi.fixture.simulator"

final class WebHomeUITests: XCTestCase {
    // A preinstalled, attested whole Tauri App, not the tiny driver target.
    private let app = XCUIApplication(bundleIdentifier: fixtureBundleIdentifier)
    private var origin = ""
    private var editor = ""

    override func setUpWithError() throws {
        continueAfterFailure = false
        origin = try XCTUnwrap(ProcessInfo.processInfo.environment["SUMI_WEB_HOME_URL"])
        editor = try XCTUnwrap(ProcessInfo.processInfo.environment["SUMI_WEB_EDITOR_URL"])
        XCTAssertTrue(origin.hasPrefix("https://127.0.0.1:"))
        // Allow cold SpringBoard to reach foreground before XCTest's ~35s app.launch() clock starts.
        _ = XCUIApplication(bundleIdentifier: "com.apple.springboard").wait(for: .runningForeground, timeout: 60)
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        launchApp("initial")
        _ = disclosure("別のTakosumiでログイン", timeout: 20)
    }

    private func launchApp(_ stage: String) {
        app.launch()
        // Read once before an element query can wait for automation startup.
        // This records an already-stopped App separately from missing Web UI.
        let state = app.state
        let attachment = XCTAttachment(string: "bundle=\(fixtureBundleIdentifier) state=\(state.rawValue)")
        attachment.name = "Whole App launch state (\(stage))"
        attachment.lifetime = .keepAlways
        add(attachment)
        XCTAssertEqual(state, .runningForeground, "The whole App stopped or lost foreground during \(stage) launch")
    }

    override func tearDownWithError() throws {
        let screenshot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        screenshot.lifetime = .keepAlways
        add(screenshot)
        let hierarchy = XCTAttachment(string: app.debugDescription)
        hierarchy.lifetime = .keepAlways
        add(hierarchy)
        app.terminate()
    }

    private func expect(_ text: String, captureResumeRejection: Bool = false) {
        XCTAssertTrue(resumeIPCResult(app.webViews.staticTexts[text].firstMatch.waitForExistence(timeout: 15), captureRejection: captureResumeRejection), text)
    }

    private func expectHost(_ address: String) throws {
        let url = try XCTUnwrap(URL(string: address))
        let host = try XCTUnwrap(url.host)
        let port = try XCTUnwrap(url.port)
        let label = "表示中のサイト \(host):\(port)"
        let site = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", label),
                                             object: app.buttons["メニュー"].firstMatch)
        XCTAssertEqual(XCTWaiter.wait(for: [site], timeout: 10), .completed)
        XCTAssertFalse(app.staticTexts[label].exists, "WebHome must not show a persistent site row")
    }

    private func connection(_ name: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@ AND label CONTAINS %@", name, origin)).firstMatch
    }

    private func entered(_ field: XCUIElement, _ value: String) {
        let delivered = XCTNSPredicateExpectation(predicate: NSPredicate(format: "value == %@", value), object: field)
        XCTAssertEqual(XCTWaiter.wait(for: [delivered], timeout: 10), .completed,
                       "The connection field did not receive the requested input")
    }

    /// WebKit can expose HTML <summary> as nested buttons or as a disclosure
    /// triangle. Tap the unique outer control with the exact accessible label.
    private func disclosure(_ label: String, alternateLabel: String? = nil, timeout: TimeInterval = 10) -> XCUIElement {
        let exact = NSPredicate(format: "label == %@ OR label == %@", label, alternateLabel ?? label)
        let buttons = app.webViews.buttons.matching(exact)
        let triangles = app.webViews.disclosureTriangles.matching(exact)
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            buttons.firstMatch.exists || triangles.firstMatch.exists
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: timeout), .completed,
                       "Missing WebHome disclosure: \(label)")
        let controls = buttons.allElementsBoundByIndex + triangles.allElementsBoundByIndex
        let outer = controls.indices.filter { index in
            controls.indices.allSatisfy { other in
                index == other || (controls[index].frame != controls[other].frame &&
                                   controls[index].frame.contains(controls[other].frame))
            }
        }
        XCTAssertEqual(outer.count, 1, "Ambiguous WebHome disclosure: \(label)")
        return controls[outer[0]]
    }

    private func addConnection(_ name: String, savedConnections: Bool = false) {
        if savedConnections { openConnectionManagement() }
        let summary = disclosure(savedConnections ? "ログイン先を追加" : "別のTakosumiでログイン")
        summary.tap()
        let nameInput = app.webViews.textFields.matching(NSPredicate(format: "placeholderValue == %@", "自分のTakosumi")).firstMatch
        let urlInput = app.webViews.textFields.matching(NSPredicate(format: "placeholderValue == %@", "https://takosumi.example.com")).firstMatch
        if !nameInput.waitForExistence(timeout: 3) && summary.exists && summary.isHittable {
            summary.tap()
        }
        XCTAssertTrue(nameInput.waitForExistence(timeout: 10))
        nameInput.tap()
        app.typeText(name)
        entered(nameInput, name)
        XCTAssertTrue(urlInput.exists)
        urlInput.tap()
        app.typeText(origin)
        entered(urlInput, origin)
        app.buttons["保存して開く"].tap()
        expect("Fixture signed out")
        expect("Remote has no App IPC")
    }

    private func link(_ name: String) {
        let link = app.webViews.links[name].firstMatch
        XCTAssertTrue(link.waitForExistence(timeout: 15), name)
        link.tap()
    }

    private func menu(_ name: String) {
        app.buttons["メニュー"].tap()
        let action = app.buttons[name].firstMatch
        XCTAssertTrue(action.waitForExistence(timeout: 10), name)
        action.tap()
    }

    private func picker() {
        menu("接続先を切り替える")
        XCTAssertTrue(connection("Work").waitForExistence(timeout: 10))
    }

    private func close() {
        menu("閉じる")
    }

    private func home() {
        let button = app.buttons["メニュー"].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 10), "The native WebHome menu is missing")
        menu("Takosumiホーム")
    }

    private func reopen(_ name: String) {
        let button = connection(name)
        XCTAssertTrue(button.waitForExistence(timeout: 10), "Saved connection \(name) is missing")
        button.tap()
    }

    private var draft: XCUIElement { app.webViews.textFields["Draft"].firstMatch }

    private func expectDraft(_ value: String, resumeDeadline: TimeInterval? = nil) {
        XCTAssertTrue(waitForDraftReadiness(resumeDeadline: resumeDeadline))
        let stored = XCTNSPredicateExpectation(predicate: NSPredicate { [self] _, _ in
            draft.value as? String == value
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [stored], timeout: 10), .completed, "Wrong profile's editor state")
        expect("Remote has no App IPC", captureResumeRejection: resumeDeadline != nil)
    }

    private func writeDraft(_ value: String) {
        expectDraft("")
        draft.tap()
        draft.typeText(value)
        expectDraft(value)
        // The real Web form keyboard may cover native menu actions; use the
        // ordinary page tap to resign it, never a script or coordinate tap.
        app.webViews.staticTexts["Notes editor"].firstMatch.tap()
    }

    private func liveDocument() -> String {
        let marker = app.webViews.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "Document ")).firstMatch
        XCTAssertTrue(marker.waitForExistence(timeout: 10))
        let value = marker.label
        XCTAssertNotNil(UUID(uuidString: String(value.dropFirst("Document ".count))))
        return value
    }

    func testWholeAppConnectionsWebHomeAndResumeStayProfileBound() throws {
        addConnection("Work")
        try expectHost(origin)
        link("Sign in Work")
        expect("Fixture home Work")
        expect("Instance data instance-Work")
        link("Account settings")
        expect("Account settings Work")
        menu("戻る")
        expect("Fixture home Work")
        link("📝 Notes")
        expect("Notes editor")
        try expectHost(editor)
        writeDraft("work-draft")
        link("Page two")
        expect("Notes page two")
        menu("戻る")
        expect("Notes editor")
        expectDraft("work-draft")
        home()
        try expectHost(origin)
        expect("Fixture home Work")
        home()
        expect("Fixture home Work")
        menu("戻る")
        expectDraft("work-draft")
        let workDocument = liveDocument()

        picker()
        reopen("Work")
        expectDraft("work-draft")
        XCTAssertEqual(liveDocument(), workDocument, "Reopening the same connection replaced its live page")
        XCUIDevice.shared.press(.home)
        guard let resumeDeadline = activateAfterBackground() else { return }
        expectDraft("work-draft", resumeDeadline: resumeDeadline)
        XCTAssertEqual(liveDocument(), workDocument, "Foreground resume replaced its live page")

        picker()
        addConnection("Personal", savedConnections: true)
        link("Sign in Personal")
        expect("Fixture home Personal")
        link("📝 Notes")
        expect("Notes editor")
        writeDraft("personal-draft")
        picker()
        reopen("Work")
        expectDraft("work-draft")
        home()
        expect("Fixture home Work")
        menu("戻る")
        expectDraft("work-draft")
        let beforeCold = liveDocument()
        picker()

        // This is actual process termination followed by a new launch. The
        // server stays alive; no connection/profile or page is pre-seeded.
        app.terminate()
        XCTAssertTrue(app.wait(for: .notRunning, timeout: 10), "The original App process did not terminate")
        launchApp("cold-resume")
        XCTAssertTrue(connection("Work").waitForExistence(timeout: 20))
        XCTAssertTrue(connection("Personal").exists)
        reopen("Work")
        expect("Notes editor")
        expectDraft("work-draft")
        try expectHost(editor)
        XCTAssertNotEqual(liveDocument(), beforeCold, "Cold launch reused the terminated document")
        home()
        expect("Fixture home Work")
        picker()
        reopen("Personal")
        expectDraft("personal-draft")
        home()
        expect("Fixture home Personal")
        close()
        XCTAssertTrue(connection("Work").waitForExistence(timeout: 10))
        reopen("Work")
        close()
        XCTAssertTrue(connection("Work").waitForExistence(timeout: 10))

        // Both native screens are closed. The actual shared confirmation must
        // name Work before any deletion is authorized, preserving Personal.
        openConnectionManagement(); let settings = disclosure("Workの設定", alternateLabel: "Workの設定, 設定")
        settings.tap()
        let clear = app.buttons["保存データを消去…"].firstMatch
        XCTAssertTrue(clear.waitForExistence(timeout: 15))
        clear.tap()
        // WebKit exposes the full heading as Other, with split StaticText children.
        XCTAssertTrue(app.webViews.otherElements["Workの保存データを消去しますか？"].firstMatch.waitForExistence(timeout: 15))
        app.buttons["保存データを消去"].tap()
        expect("Workのサイトデータを消去しました。")
        reopen("Work")
        expect("Fixture signed out")
        try expectHost(origin)
        link("Sign in Work")
        expect("Fixture home Work")
        link("📝 Notes")
        expectDraft("")
        close()
        XCTAssertTrue(connection("Personal").waitForExistence(timeout: 10))
        reopen("Personal")
        expect("Fixture home Personal")
        expect("Instance data instance-Personal")
        link("📝 Notes")
        expectDraft("personal-draft")
        close()
        XCTAssertTrue(connection("Work").waitForExistence(timeout: 10))
    }

    private enum ResumeStateEndpoint: String {
        case activateReturned = "activate-returned"
        case noIPCRejected = "no-ipc-rejected"
    }

    private func attachResumeState(_ endpoint: ResumeStateEndpoint) {
        // A single genuine SDK endpoint sample carries no additional verdict.
        let state = app.state
        let attachment = XCTAttachment(string: "bundle=\(fixtureBundleIdentifier) phase=\(endpoint.rawValue) state=\(state.rawValue)")
        attachment.name = "Whole App resume state (\(endpoint.rawValue))"
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func activateAfterBackground() -> TimeInterval? {
        // Both waits share the original Draft readiness budget, including time spent activating.
        let deadline = ProcessInfo.processInfo.systemUptime + 15
        guard waitForResumePhase(until: deadline, matching: { [self] in
            let state = app.state
            return state == .runningBackground || state == .runningBackgroundSuspended
        }) else {
            XCTFail("The whole App did not enter the background after pressing Home")
            return nil
        }
        app.activate()
        attachResumeState(.activateReturned)
        return deadline
    }

    private func resumeIPCResult(_ matched: Bool, captureRejection: Bool) -> Bool {
        if captureRejection && !matched {
            attachResumeState(.noIPCRejected)
        }
        return matched
    }

    private func waitForDraftReadiness(resumeDeadline: TimeInterval?) -> Bool {
        guard let deadline = resumeDeadline else {
            return draft.waitForExistence(timeout: 15)
        }
        return waitForResumePhase(until: deadline) { [self] in
            guard app.state == .runningForeground else { return false }
            return draft.exists
        }
    }

    private func waitForResumePhase(until deadline: TimeInterval, matching: @escaping () -> Bool) -> Bool {
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in matching() }, object: nil)
        let remaining = deadline - ProcessInfo.processInfo.systemUptime
        guard remaining > 0 else { return false }
        return XCTWaiter.wait(for: [ready], timeout: remaining) == .completed
            && ProcessInfo.processInfo.systemUptime <= deadline
    }

    private func openConnectionManagement() {
        let toggle = app.webViews.buttons["ログイン先を管理"].firstMatch
        XCTAssertTrue(toggle.waitForExistence(timeout: 10))
        toggle.tap()
    }
}
