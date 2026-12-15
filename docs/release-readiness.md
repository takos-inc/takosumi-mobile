# Takosumi Mobile Release Readiness Checklist / リリース準備チェックリスト

Operator checklist for shipping `com.takosumi` (Takosumi App) to Apple App Store and Google Play, and for enabling Universal Links / Android App Links and push notifications. Keep all private keys, signing credentials, Team IDs, and private evidence **outside** this public repository.

`com.takosumi`（Takosumi App）を Apple App Store / Google Play へ公開し、Universal Links・Android App Links・プッシュ通知を有効化するための運用チェックリストです。秘密鍵・署名資格情報・Team ID・非公開証跡はこの公開リポジトリの外に保管してください。

---

## 1. Universal Links (iOS) — `TAKOSUMI_APPLE_APP_IDS`

- **Entitlements / 権限設定**: Configure Associated Domains `applinks:app.takosumi.com` on the `com.takosumi` App ID in Apple Developer and include it in the signed iOS release entitlements.
- **Server AASA / サーバー側設定**: Set `TAKOSUMI_APPLE_APP_IDS="<TEAM_ID>.com.takosumi"` on the `app.takosumi.com` Takosumi deployment so `https://app.takosumi.com/.well-known/apple-app-site-association` serves the verified App ID for `/install` and `/install/*`.
- **Verify / 確認**:
  - Fetch `https://app.takosumi.com/.well-known/apple-app-site-association` (`200 OK`, `application/json`, no redirect).
  - Confirm Apple CDN (`app-site-association.cdn-apple.com`) serves the matching `<TEAM_ID>.com.takosumi` entry before TestFlight / production verification.

## 2. Android App Links — `TAKOSUMI_ANDROID_APP_LINKS`

- **Signing Fingerprint / 署名フィンガープリント**: Enable **Play App Signing** in Google Play Console and copy the SHA-256 certificate fingerprint(s) (Play App Signing key + any internal/debug verification key if needed on staging).
- **Server Asset Links / サーバー側設定**: Set `TAKOSUMI_ANDROID_APP_LINKS` on the `app.takosumi.com` Takosumi deployment as a JSON array matching `deploy/platform/app-links.ts`:
  ```json
  [{"packageName":"com.takosumi","sha256CertFingerprints":["<SHA256_FINGERPRINT>"]}]
  ```
  so `https://app.takosumi.com/.well-known/assetlinks.json` serves `delegate_permission/common.handle_all_urls` for `com.takosumi`.
- **Verify / 確認**:
  - Fetch `https://app.takosumi.com/.well-known/assetlinks.json` (`200 OK`, `application/json`, no redirect) and verify the `package_name` (`com.takosumi`) and `sha256_cert_fingerprints` match before device testing.
  - Run `env -u NODE_ENV bun run tauri:android-manifest:verify` after `bun run tauri:android:init` and `bun run tauri:android-manifest:apply` to verify `android:autoVerify="true"` on `https://app.takosumi.com/install`.
  - On a physical device, run `adb shell pm get-app-links com.takosumi` and confirm `app.takosumi.com: verified`.

## 3. Push Delivery (APNs & FCM) / プッシュ通知配信

- **Relay / リレー**: Deploy `relay/` with production APNs `.p8` credentials and FCM HTTP v1 service account credentials (never stored in Git). Set `VITE_TAKOSUMI_PUSH_RELAY_ORIGIN` in the release build environment.
- **iOS**: Enable Push Notifications capability on `com.takosumi` and initialize with `env -u NODE_ENV bun run tauri:ios:init:release` (which passes `--apple-environment production`) so the generated `.entitlements` carries `aps-environment = production` and `Info.plist` carries `TakosApnsEnvironment = production` (for App Store builds where Apple strips `embedded.mobileprovision`). Verify foreground remote banners (`UNPushNotificationTrigger`), background, terminated, tap-to-open, and token rotation.
- **Android**: Supply release `google-services.json` locally/in CI release secret storage (never committed). Debug builds without `google-services.json` degrade safely (`push_unavailable`) without crashing. Verify foreground, background, terminated, tap-to-open, and token rotation.

## 4. Native Build, Signing & Store Requirements / ビルド・署名・ストア要件

- **iOS**:
  - `src-tauri/tauri.conf.json` pins `bundle.iOS.minimumSystemVersion` (`15.4`); isolated per-connection profiles require iOS 17+.
  - All `src-tauri/icons/ios/AppIcon-*.png` assets must remain opaque RGB (`colorType=2`, zero alpha channel) to satisfy `ITMS-90717` (verified automatically by `tests/web-home-install-handoff.test.ts`).
  - Run `env -u NODE_ENV bun run tauri:ios:init:release`, confirm `aps-environment` is `production` in both the generated `.entitlements` and the signed release `.xcarchive` / `.ipa`, and upload via App Store Connect / TestFlight. (Use `bun run tauri:ios:init` only for local development builds.)
- **Android**:
  - `src-tauri/tauri.conf.json` pins `bundle.android.minSdkVersion: 28`.
  - Run `bun run tauri:android:init`, apply manifest, build signed release `.aab` with the upload keystore, and upload to Google Play Console with Play App Signing enabled.

## 5. Real-Device Install-Handoff E2E / 実機インストールハンドオフ E2E 確認

Before promoting a release build, execute the full roundtrip on both a physical iPhone (iOS 17+) and a physical Android device:

1. **Cold launch & warm launch via Universal Link / App Link**:
   - From `yurucommu-mobile`, `yurumeet-mobile`, or `takos-mobile`, trigger `https://app.takosumi.com/install?...` (with `product`, `return_uri`, and `handoff_nonce`).
   - Confirm Takosumi App opens **Shared Web Home** (`src/entry.tsx` -> `<WebHome>`) displaying the explicit install confirmation card (source label, calling app, and `https://app.takosumi.com`).
2. **New profile & existing profile flows**:
   - On a clean install with no saved connection for `https://app.takosumi.com`, tap **app.takosumi.comを追加して開く** and verify a new isolated UUID profile opens directly at `https://app.takosumi.com/install?...`.
   - Confirm the native **Takosumiホーム** menu item navigates to `https://app.takosumi.com/` (never replaying `/install?...`), and closing/reopening resumes normally without replaying `/install?...`.
   - With multiple saved connections, trigger `takosumi://install?...`, pick a connection explicitly, and verify it opens `/install?...` in that profile.
   - Verify tapping **キャンセル** dismisses the card without opening any screen or creating a profile.
3. **Return-to-caller callback**:
   - Complete install/connect in the WebHome screen and tap the return link (`yurucommu://connect`, `yurume://connect`, or `takos://connect`).
   - Confirm the native external-app confirmation sheet appears (`.externalConfirm` policy) and returns cleanly to the calling app with `handoff_nonce` verified.

## 6. Release Evidence & Gate Verification / 証跡記録とゲート確認

Copy `release/mobile-release-evidence.example.json` to an operator-managed `release/mobile-release-evidence.json` (or point `MOBILE_RELEASE_EVIDENCE_FILE` outside the repo). Keep every item `"not-run"` until executed on real release artifacts/devices, then update ALL required fields before running the release gates:

- **Top-level**: `releaseVersion` (matching `tauri.conf.json` / `package.json` / `Cargo.toml`) and `generatedAt` (exact UTC ISO timestamp).
- **Artifacts & screenshots**: replace every `"private:replace-with-..."` `evidenceRef` and non-zero `sha256: <64 hex>` digest (`artifacts.iosArchive`, `artifacts.androidAab`, `store.appStore.screenshots[*]`, `store.googlePlay.screenshots[*]`).
- **Signing & store review booleans**: set `signing.android.playAppSigning: true`, `store.appStore.listingReviewed: true`, `store.appStore.privacyNutritionReviewed: true`, `store.googlePlay.listingReviewed: true`, `store.googlePlay.dataSafetyReviewed: true`, and replace all `"private:replace-with-..."` signing/store refs.
- **Verification results & timestamps**: after capturing every listed case in `cases`, set `"result": "passed"` (and `"status": "passed"`), real `capturedAt` UTC ISO timestamps, real `device` / `osVersion` strings in `deviceSmoke`, and real `"private:..."` `evidenceRef`s across `nativeSecurity`, `mobileOidc`, `remotePush`, and `deviceSmoke`.
- **Attestation**: attach the matching signed/verified `release/mobile-release-attestation.json` (or `MOBILE_RELEASE_ATTESTATION_FILE`), then run:

```bash
env -u NODE_ENV bun run release:repo-check
env -u NODE_ENV bun run release:evidence-check
env -u NODE_ENV bun run release:status
```
