import XCTest

final class DownloadUITests: XCTestCase {
    private let app = XCUIApplication(bundleIdentifier: "com.takosumi.fixture.download")
    private let filesApp = XCUIApplication(bundleIdentifier: "com.apple.DocumentsApp")
    private var lastClosedAt: Date?
    private var fixtureDestinationConfirmed = false

    private func menuAction(_ title: String) -> XCUIElement {
        let menu = app.buttons["メニュー"].firstMatch
        XCTAssertTrue(menu.waitForExistence(timeout: 10), "The compact WebHome menu is missing")
        menu.tap()
        return app.buttons[title].firstMatch
    }

    override func setUpWithError() throws {
        continueAfterFailure = false
        let url = try XCTUnwrap(ProcessInfo.processInfo.environment["SUMI_DOWNLOAD_URL"])
        app.launchEnvironment["SUMI_DOWNLOAD_URL"] = url
        app.launchArguments = ["-AppleLanguages", "(en)", "-AppleLocale", "en_US"]
        app.launch()
        XCTAssertTrue(app.buttons["Work"].waitForExistence(timeout: 15))
        let configuration = app.staticTexts["fixture-receipt"].label
        let attachment = XCTAttachment(string: configuration)
        attachment.name = "Actual fixture bundle and Documents configuration"
        attachment.lifetime = .keepAlways
        add(attachment)
        let data = try XCTUnwrap(configuration.data(using: .utf8))
        let value = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        XCTAssertEqual(value["fileSharing"] as? Bool, true, "The installed fixture must expose its own Documents")
        XCTAssertEqual(value["documentsInPlace"] as? Bool, true)
        XCTAssertEqual(value["displayName"] as? String, "Download Fixture")
        XCTAssertEqual(value["seedPresent"] as? Bool, true)
    }

    override func tearDownWithError() throws {
        let screenshot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        screenshot.lifetime = .keepAlways
        add(screenshot)
        let hierarchy = XCTAttachment(string: app.debugDescription)
        hierarchy.name = "Download host hierarchy at teardown"
        hierarchy.lifetime = .keepAlways
        add(hierarchy)
        let filesHierarchy = XCTAttachment(string: filesApp.state == .notRunning
            ? "DocumentsApp is not running" : filesApp.debugDescription)
        filesHierarchy.name = "DocumentsApp hierarchy at teardown"
        filesHierarchy.lifetime = .keepAlways
        add(filesHierarchy)
        app.terminate()
    }

    private func tapLink(_ name: String, reopen: (() -> Void)? = nil) {
        promptCooldown(name)
        let link = app.webViews.links[name].firstMatch
        // The wait's own verdict never changes; on a painted page that still
        // misses its link, the counts name which mechanism actually failed:
        // an extra full-screen window, a second live webview, or a webview
        // whose web-content accessibility never arrived (links stays 0 while
        // the native bar and scroll bars still enumerate).
        // The screen's own Progress bar separates the observed variants:
        // "never fetched" (42797894615: 10%, zero server requests), "fetched
        // but never painted" (43026070035: served, still 10%) and "loaded
        // but a11y-empty" (42729892985: page painted and served).
        let state = { [app] in
            // Run 43173821786: the link wait timed out while the Progress bar
            // was absent entirely, and firstMatch.value threw the diagnostic
            // away before the designed reload/reopen could run. A value read
            // still requires a resolved element, so absence must be checked
            // first — "absent" then names a fourth variant (page painted, no
            // progress ever reported) rather than masking the wait's verdict.
            let progress = app.progressIndicators["Progress"].firstMatch
            let progressText = progress.exists
                ? ((progress.value as? String) ?? "unreadable") : "absent"
            return "windows=\(app.windows.count) webViews=\(app.webViews.count) links=\(app.webViews.links.count) staticTexts=\(app.webViews.staticTexts.count) progress=\(progressText)"
        }
        if !link.waitForExistence(timeout: 15) {
            // A page still empty past the bound is the one a user reloads;
            // send that same reload through the screen's own control once
            // and re-wait. The oracle never changes — the link must appear
            // for real — so a persistently broken or starved page still
            // fails with both states named: whether the reload changed
            // anything separates "recoverable stall" from "stays broken".
            let starved = state()
            let reload = menuAction("再読み込み")
            let reloaded = reload.waitForExistence(timeout: 5)
            var reopened = false
            if reloaded { reload.tap() }
            else { app.buttons["メニュー"].tap() }
            if !link.waitForExistence(timeout: 15), let reopen {
                // A reload that changed nothing — or no reload control at
                // all while the screen still stands — means the WebView
                // itself is suspect: close the screen and re-open the
                // profile, the same recovery a user performs — a fresh
                // WKWebView replaces a wedged or dead web-content process
                // (run 43068513364: userReload=attempted, identical counts,
                // zero server requests — the fetch never left the WebView).
                // The caller's closure re-drives to the page this link lives
                // on; closeScreen's own asserts keep a broken screen honest.
                closeScreen()
                reopen()
                reopened = true
            }
            let settled = link.waitForExistence(timeout: 15)
            if reloaded || reopened {
                // Recoveries count too: a retried pass is not a clean pass.
                print("\(name) retried: userReload=\(reloaded ? "attempted" : "unavailable") reopen=\(reopened ? "attempted" : "unavailable") settled=\(settled)")
            }
            XCTAssertTrue(settled,
                          "\(name); userReload=\(reloaded ? "attempted" : "unavailable"); reopen=\(reopened ? "attempted" : "unavailable"); starved=[\(starved)] after=[\(state())]")
        }
        // The prompt cooldown also governs a tap right after a reopened
        // screen: closeScreen() re-stamps lastClosedAt, so a fast fresh
        // render could land this tap inside the blocked window.
        promptCooldown(name)
        link.tap()
    }

    private func promptCooldown(_ name: String) {
        // The product's three-second prompt cooldown governs link taps that
        // follow a screen close. Evaluated again right before the tap so a
        // fast render after a reopen cannot land inside the blocked window.
        guard name != "Fixture sign in", let closed = lastClosedAt else { return }
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            Date().timeIntervalSince(closed) >= 3.1
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [ready], timeout: 5), .completed)
    }

    private func acceptSave() {
        let alert = app.alerts["ファイルを保存"]
        XCTAssertTrue(alert.waitForExistence(timeout: 30))
        alert.buttons["保存"].tap()
    }

    private func closeScreen() {
        XCTAssertFalse(exportSurfaceBlocksHost(),
                       "Cannot close the App screen while the OS export surface still blocks the host")
        let close = menuAction("閉じる")
        XCTAssertTrue(close.waitForExistence(timeout: 20), "The screen's own close control is missing")
        // An OS export surface can still be dismissing when the element
        // already exists: its tap then computes hit point {-1,-1} and lands
        // nowhere (run 42971293681: the Files save kept the sheet up for
        // several more seconds). Wait until the real control is hittable —
        // same bound.
        let deadline = Date().addingTimeInterval(20)
        while !close.isHittable && Date() < deadline {
            Thread.sleep(forTimeInterval: 0.1)
        }
        // A dismissed share sheet can leave its host window registered in
        // the accessibility tree after it visibly closes: the control then
        // reports covered while nothing is on top (run 43017266783: the
        // button existed on a clean screen yet stayed non-hittable >10 s).
        // After refusing an actual Files picker above, preserve the ordinary
        // tap for this stale-host case. "Inspect files" must still appear;
        // no coordinates or replacement close operation bypass the control.
        let covered = !close.isHittable
        close.tap()
        XCTAssertTrue(app.buttons["Inspect files"].waitForExistence(timeout: 30),
                      covered ? "閉じる stayed covered and its tap landed nowhere"
                              : "Close did not return to the file list")
        lastClosedAt = Date()
    }

    private func inspect(cookie: Bool, blob: Bool, closed: Bool = false) throws {
        app.buttons["Inspect files"].tap()
        let ready = XCTNSPredicateExpectation(predicate: NSPredicate { [self] _, _ in
            guard let data = app.staticTexts["fixture-receipt"].label.data(using: .utf8),
                  let value = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return false }
            return value["cookie"] as? Bool == cookie && value["blob"] as? Bool == blob &&
                value["temporaryCount"] as? Int == 0 && value["sentinel"] as? Bool == true &&
                value["closedDuringTransfer"] as? Bool == closed && value["closeTimedOut"] as? Bool == false &&
                value["closedDuringExport"] as? Bool == true && value["exportFileRetained"] as? Bool == true &&
                value["exportCloseTimedOut"] as? Bool == false
        }, object: nil)
        let receiptResult = XCTWaiter.wait(for: [ready], timeout: 20)
        XCTAssertEqual(receiptResult, .completed, app.staticTexts["fixture-receipt"].label)
        if receiptResult == .completed && cookie && !blob { fixtureDestinationConfirmed = true }
    }

    private func exportToFixtureDocuments(afterSessionClose: Bool = false) {
        // The share sheet action is a cell/button that owns the labelled title.
        // Older iOS put "Save to Files" on actionGroupCell itself; the observed
        // iOS 26 hierarchy (run 43141585764) keeps it only on the nested
        // cellTitleLabel and leaves the cell unlabelled, so resolve the real
        // control through its labelled descendant. Do not substitute the bare
        // title text or an export result.
        let actionTypes = [XCUIElement.ElementType.cell.rawValue, XCUIElement.ElementType.button.rawValue] as NSArray
        let saveToFiles = app.descendants(matching: .any)
            .matching(NSPredicate(format: "elementType IN %@", actionTypes))
            .containing(NSPredicate(format: "label == %@", "Save to Files"))
            .firstMatch
        // Standard English iOS fixture. Missing actions fail; no fake export.
        if !saveToFiles.waitForExistence(timeout: 15) { app.swipeUp() }
        // Run 43218039839 tapped the real action cell, but its share sheet
        // stayed up with unresolved activity icons. Existence alone does
        // not establish an actionable control. Reuse the second wait for
        // readiness and keep the resolved state as evidence; this does not
        // establish why the OS activity failed to open.
        var lastReadiness = "No completed readiness evaluation"
        let actionable = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            let startedAt = Date().timeIntervalSince1970
            let exists = saveToFiles.exists
            let existsAt = Date().timeIntervalSince1970
            guard exists else {
                lastReadiness = "startedAt=\(startedAt) exists=false existsAt=\(existsAt) enabled=unread hittable=unread"
                return false
            }
            let enabled = saveToFiles.isEnabled
            let enabledAt = Date().timeIntervalSince1970
            guard enabled else {
                lastReadiness = "startedAt=\(startedAt) exists=true existsAt=\(existsAt) enabled=false enabledAt=\(enabledAt) hittable=unread"
                return false
            }
            let hittable = saveToFiles.isHittable
            let hittableAt = Date().timeIntervalSince1970
            lastReadiness = "startedAt=\(startedAt) exists=true existsAt=\(existsAt) enabled=true enabledAt=\(enabledAt) hittable=\(hittable) hittableAt=\(hittableAt)"
            return hittable
        }, object: nil)
        let ready = XCTWaiter.wait(for: [actionable], timeout: 15)
        let verdict = XCTAttachment(string: "Readiness wait result: \(ready)\nLast existing predicate reads: \(lastReadiness)")
        verdict.name = "Save to Files readiness verdict"
        verdict.lifetime = .keepAlways
        add(verdict)
        XCTAssertEqual(ready, .completed, "Save to Files did not become enabled and hittable")
        attachExportAction(saveToFiles, stage: "after readiness wait")
        if afterSessionClose {
            // Keep the real activity pending while the host removes the
            // session and observes the input file. Final receipt also requires
            // that removal and byte observation actually happened.
            let started = Date()
            let retained = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
                Date().timeIntervalSince(started) >= 1
            }, object: nil)
            XCTAssertEqual(XCTWaiter.wait(for: [retained], timeout: 3), .completed)
            XCTAssertTrue(saveToFiles.exists, "Session removal dismissed the OS export")
        }
        XCTAssertTrue(saveToFiles.exists && saveToFiles.isEnabled && saveToFiles.isHittable,
                      "Save to Files lost readiness before its tap")
        attachExportAction(saveToFiles, stage: "immediately before the real tap")
        saveToFiles.tap()
        XCTContext.runActivity(named: "Immediately after the real Save to Files action") { _ in
            let screenshot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            screenshot.lifetime = .keepAlways
            add(screenshot)
        }
        // The picker can reopen one level above the remembered folder — a
        // location level where Save legitimately does not exist until a
        // folder is chosen — and its remote view takes tens of seconds to
        // attach on a cold Intel iOS 26.5 simulator (run 49372613030:
        // Browse View (Picker) materialized ~50 s after tapping Save to Files).
        // Wait for the picker itself before looking for any control in it.
        filesElement("OS Files export picker did not open", timeout: 90) {
            $0.otherElements["Browse View (Picker)"].firstMatch
        }
        // Files remembers the previously selected folder for the next export.
        // A known current destination is safe to save directly.
        if filesExists({ $0.navigationBars["Download Fixture"] }) {
            saveToFixtureDocuments()
            return
        }

        // Prefer the actual destination folder when it is already visible.
        // In particular, do this before considering Browse: iOS can expose a
        // navigation BackButton labelled Browse while the picker is already
        // inside a known Files location.
        if let folder = firstHittableFilesElement({ $0.staticTexts["Download Fixture"].firstMatch }) {
            folder.tap()
            saveToFixtureDocuments()
            return
        }

        let rememberedLocalParent = filesExists { host in
            host.navigationBars.buttons["On My iPhone"].firstMatch
        }
        // The prior receipt proves the exact fixture destination was used.
        // Reuse it only when Files has retained the location and Save is a
        // real enabled control; a generic visible Save alone is insufficient.
        if fixtureDestinationConfirmed && rememberedLocalParent,
           let save = firstHittableFilesElement({ $0.buttons["Save"].firstMatch }) {
            save.tap()
            waitForFilesDismissal()
            return
        }

        let localLocationRow: (XCUIApplication) -> XCUIElement = { host in
            let button = host.buttons["On My iPhone"].firstMatch
            if button.exists && button.identifier != "BackButton" { return button }
            let cell = host.cells["On My iPhone"].firstMatch
            if cell.exists { return cell }
            return host.otherElements["On My iPhone"].firstMatch
        }
        let knownLocalRoute = rememberedLocalParent || filesExists { host in
            host.navigationBars.staticTexts["On My iPhone"].firstMatch
        }
        if !knownLocalRoute, let local = firstHittableFilesElement(localLocationRow) {
            local.tap()
        } else if !knownLocalRoute {
            // A Browse control that resolves to a generic BackButton is
            // ambiguous. Preserve the current route and fail on the missing
            // target below instead of navigating away from it.
            if let browse = filesOptional({ $0.buttons["Browse"].firstMatch }, timeout: 3),
               browse.identifier != "BackButton", browse.isEnabled, browse.isHittable {
                browse.tap()
            }
            guard let local = filesHittableElement("Files On My iPhone did not appear", timeout: 45,
                                                    localLocationRow) else { return }
            local.tap()
        }
        // Entering the local location and already being inside it both lead
        // through the actual fixture child before the Save control.
        guard let folder = filesHittableElement("Download Fixture folder did not appear", timeout: 30, {
            $0.staticTexts["Download Fixture"].firstMatch
        }) else { return }
        folder.tap()
        saveToFixtureDocuments()
    }

    private func saveToFixtureDocuments() {
        guard let save = filesHittableElement("OS Files export Save did not remain", timeout: 30, {
            $0.buttons["Save"].firstMatch
        }) else { return }
        save.tap()
        waitForFilesDismissal()
    }

    private func firstHittableFilesElement(_ query: (XCUIApplication) -> XCUIElement) -> XCUIElement? {
        for host in [app, filesApp] {
            let element = query(host)
            if element.exists && element.isEnabled && element.isHittable { return element }
        }
        return nil
    }

    private func filesHittableElement(_ what: String, timeout: TimeInterval,
                                      _ query: (XCUIApplication) -> XCUIElement) -> XCUIElement? {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if let element = firstHittableFilesElement(query) { return element }
            Thread.sleep(forTimeInterval: 0.1)
        }
        let state = filesApp.state
        let provider = state == .notRunning ? "DocumentsApp is not running" : filesApp.debugDescription
        let attachment = XCTAttachment(string: "Host hierarchy:\n\(app.debugDescription)\n\nDocumentsApp state: \(state)\n\(provider)")
        attachment.name = "Files route at failure: \(what)"
        attachment.lifetime = .keepAlways
        add(attachment)
        XCTFail(what)
        return nil
    }

    private func attachExportAction(_ action: XCUIElement, stage: String) {
        let state = action.exists
            ? "enabled=\(action.isEnabled) hittable=\(action.isHittable) frame=\(action.frame)\n\(action.debugDescription)"
            : "Save to Files is unresolved"
        let attachment = XCTAttachment(string: state)
        attachment.name = "Save to Files \(stage)"
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func waitForFilesDismissal() {
        // The underlying close button exists while Files still covers it
        // (43202312305). Save must return control to the native host before
        // a later Close tap exercises the product; keep the same bound.
        let dismissed = XCTNSPredicateExpectation(predicate: NSPredicate { [self] _, _ in
            !exportSurfaceBlocksHost(requiringHostReturn: true)
        }, object: nil)
        XCTAssertEqual(XCTWaiter.wait(for: [dismissed], timeout: 30), .completed,
                       "Save did not return control from the OS export surface")
    }

    private func exportSurfaces(_ host: XCUIApplication) -> XCUIElementQuery {
        let names = ["Browse View (Picker)", "ActivityListView"] as NSArray
        return host.descendants(matching: .any).matching(NSPredicate(
            format: "identifier IN %@ OR label IN %@ OR elementType == %d",
            names, names, XCUIElement.ElementType.popover.rawValue))
    }

    private func nativeHostReady() -> Bool {
        let menu = app.buttons["メニュー"].firstMatch
        return app.state == .runningForeground && menu.exists && menu.isEnabled && menu.isHittable
    }

    private func exportSurfaceBlocksHost(requiringHostReturn: Bool = false) -> Bool {
        // 43224385576: the Blob picker visibly dismissed inside this wait,
        // yet the absence gate still matched. Provider AX retention is an
        // inference; that run did not record its teardown hierarchy. Host
        // absence alone is insufficient: that remote picker was absent there even
        // while visible. Keep any host surface blocking; provider-only AX
        // can stop blocking only with a positive native-host return and no
        // interactive provider surface. Non-hittable alone proves nothing.
        if exportSurfaces(app).firstMatch.exists { return true }
        // The post-Save wait must positively return to the host. Ordinary
        // Close keeps its separate existing readiness wait when Files is absent.
        if requiringHostReturn && !nativeHostReady() { return true }
        // 43248197436: Files exited after OS Save. Enumerating its AX roots
        // then fails the test itself. The post-Save wait requires the positive
        // host return above; ordinary Close retains its own readiness wait.
        // Neither caller should resolve the ended provider's dead AX tree.
        switch filesApp.state {
        case .notRunning: return false
        case .unknown: return true
        default: break
        }
        let surfaces = exportSurfaces(filesApp)
        guard surfaces.firstMatch.exists else { return false }
        let provider = surfaces.allElementsBoundByIndex
        if provider.isEmpty { return false }
        guard nativeHostReady() else { return true }
        return provider.contains { surface in
            surface.isHittable || surface.descendants(matching: .any)
                .allElementsBoundByIndex.contains { $0.isHittable }
        }
    }

    // The iOS 26 Files export picker is hosted by com.apple.DocumentsApp. Its
    // controls can surface inside the fixture's remote-view hierarchy or only
    // in the provider's own process, depending on presentation. Query both real
    // hierarchies within the same bound; a missing control stays a failure and
    // never substitutes an export result for a touch.
    private func filesElement(_ what: String, timeout: TimeInterval = 10, _ query: (XCUIApplication) -> XCUIElement) -> XCUIElement {
        var element = query(app)
        let deadline = Date().addingTimeInterval(timeout)
        while !element.exists && Date() < deadline {
            Thread.sleep(forTimeInterval: 0.1)
            let remote = query(filesApp)
            element = remote.exists ? remote : query(app)
        }
        XCTAssertTrue(element.exists, what)
        return element
    }

    private func filesOptional(_ query: (XCUIApplication) -> XCUIElement, timeout: TimeInterval) -> XCUIElement? {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            let element = query(app)
            if element.exists { return element }
            let remote = query(filesApp)
            if remote.exists { return remote }
            Thread.sleep(forTimeInterval: 0.1)
        }
        let element = query(app)
        return element.exists ? element : (query(filesApp).exists ? query(filesApp) : nil)
    }

    private func filesExists(_ query: (XCUIApplication) -> XCUIElement) -> Bool {
        query(app).exists || query(filesApp).exists
    }

    func testOriginalResponsesExportAndRetireWithinTheirProfile() throws {
        try XCTContext.runActivity(named: "Cookie response: retain original file across session removal until OS export") { _ in
            app.buttons["Work, close during export"].tap()
            tapLink("Fixture sign in") { self.app.buttons["Work, close during export"].tap() }
            XCTAssertTrue(app.webViews.staticTexts["Fixture signed in"].waitForExistence(timeout: 10))
            tapLink("Cookie attachment") {
                self.app.buttons["Work, close during export"].tap()
                // The cookie lives in the profile's data store, so a reopened
                // screen may land already signed in; only re-sign-in when the
                // sign-in link is what actually renders.
                if self.app.webViews.links["Fixture sign in"].firstMatch.waitForExistence(timeout: 8) {
                    self.tapLink("Fixture sign in")
                }
            }
            acceptSave()
            exportToFixtureDocuments(afterSessionClose: true)
            closeScreen()
            try inspect(cookie: true, blob: false)
        }
        try XCTContext.runActivity(named: "Blob response: real page Blob and OS export bytes") { _ in
            app.buttons["Work"].tap()
            tapLink("Blob export") {
                self.app.buttons["Work"].tap()
                if self.app.webViews.links["Fixture sign in"].firstMatch.waitForExistence(timeout: 8) {
                    self.tapLink("Fixture sign in")
                }
            }
            acceptSave()
            exportToFixtureDocuments()
            closeScreen()
            try inspect(cookie: true, blob: true)
        }
        try XCTContext.runActivity(named: "Other UUID profile has no inherited cookie") { _ in
            app.buttons["Personal"].tap()
            tapLink("Cookie attachment") { self.app.buttons["Personal"].tap() }
            XCTAssertTrue(app.webViews.staticTexts["Cookie denied"].waitForExistence(timeout: 10))
            XCTAssertFalse(app.alerts["ファイルを保存"].exists)
            closeScreen()
            try inspect(cookie: true, blob: true)
        }
        try XCTContext.runActivity(named: "Decline does not write a temporary file") { _ in
            app.buttons["Work"].tap()
            tapLink("Cookie attachment") {
                self.app.buttons["Work"].tap()
                if self.app.webViews.links["Fixture sign in"].firstMatch.waitForExistence(timeout: 8) {
                    self.tapLink("Fixture sign in")
                }
            }
            let alert = app.alerts["ファイルを保存"]
            XCTAssertTrue(alert.waitForExistence(timeout: 10))
            alert.buttons["キャンセル"].tap()
            closeScreen()
            try inspect(cookie: true, blob: true)
        }
        try XCTContext.runActivity(named: "Cancel a slow actual response and retire its partial file") { _ in
            app.buttons["Work"].tap()
            tapLink("Slow attachment") {
                self.app.buttons["Work"].tap()
                if self.app.webViews.links["Fixture sign in"].firstMatch.waitForExistence(timeout: 8) {
                    self.tapLink("Fixture sign in")
                }
            }
            acceptSave()
            let progress = app.alerts["ダウンロード中"]
            XCTAssertTrue(progress.waitForExistence(timeout: 10))
            let bytes = progress.staticTexts.matching(NSPredicate(format: "label MATCHES %@", "(?s)slow\\.bin\\n\\n[1-9][0-9,.]*\\s.*")).firstMatch
            XCTAssertTrue(bytes.waitForExistence(timeout: 10), "Real transfer progress must receive bytes before cancel")
            progress.buttons["キャンセル"].tap()
            closeScreen()
            try inspect(cookie: true, blob: true)
        }
        try XCTContext.runActivity(named: "Real session removal stops an active writer before cleanup") { _ in
            app.buttons["Work, close during transfer"].tap()
            tapLink("Slow attachment") {
                self.app.buttons["Work, close during transfer"].tap()
                if self.app.webViews.links["Fixture sign in"].firstMatch.waitForExistence(timeout: 8) {
                    self.tapLink("Fixture sign in")
                }
            }
            acceptSave()
            XCTAssertTrue(app.buttons["Inspect files"].waitForExistence(timeout: 30))
            try inspect(cookie: true, blob: true, closed: true)
        }
    }
}
