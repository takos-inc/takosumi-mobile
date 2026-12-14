package com.takosumi.appscreen

import android.app.Activity
import android.app.ActivityManager
import android.content.ActivityNotFoundException
import android.content.ContentResolver
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.graphics.drawable.RippleDrawable
import android.net.Uri
import android.net.http.SslError
import android.os.Bundle
import android.os.Message
import android.os.SystemClock
import android.text.TextUtils
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.webkit.GeolocationPermissions
import android.webkit.PermissionRequest
import android.webkit.RenderProcessGoneDetail
import android.webkit.SslErrorHandler
import android.webkit.ValueCallback
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import android.widget.LinearLayout
import android.widget.PopupMenu
import android.widget.ProgressBar
import android.widget.TextView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AlertDialog
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import java.io.ByteArrayInputStream
import java.lang.ref.WeakReference
import java.util.UUID
import java.util.concurrent.atomic.AtomicBoolean

/**
 * One installed app, shown in a native WebView under a thin bar: the current
 * host (always visible; there is no address field), back, reload, close and a
 * menu with share, the browser view, the browser, the app's declared native
 * app, 開き方を変える, add to the home screen and switch apps. Each app runs
 * in its own task (FLAG_ACTIVITY_NEW_DOCUMENT) named and drawn after the app,
 * so Recents lists apps separately.
 *
 * The main frame shows only the app's own origin and the instance's Accounts
 * origin. Any other https page, such as an external sign-in (Google forbids
 * OAuth in embedded webviews), opens in the browser view over this screen;
 * closing it comes back here.
 */
class AppScreenActivity : AppCompatActivity() {
    private lateinit var request: ScreenRequest
    private var entry: AppScreenRegistry.Entry? = null
    private var lastKnownUrl: String = ""
    private var visible = false
    private var resumed = false
    private var evicted = false
    private var profileGeneration = 0L
    private var externalDialog: AlertDialog? = null
    private var lastExternalDeclinedAt = 0L
    private var lastBrowserViewAt = 0L
    private var lastDownloadPromptAt = 0L
    private data class BlobExport(
        val owner: AppScreenRegistry.Entry,
        val generation: Long,
        val document: Long,
        val page: String,
        val url: String,
        val name: String,
        val mime: String,
        val token: String = "takosumiExport${UUID.randomUUID().toString().replace("-", "")}",
        var reader: AppScreenBlobReader? = null,
        val canceled: AtomicBoolean = AtomicBoolean(false),
        var documentUri: Uri? = null,
        var awaitingPicker: Boolean = false,
        var writing: Boolean = false,
        var startedAt: Long = 0L,
    )
    private var blobExport: BlobExport? = null
    private var downloadDialog: AlertDialog? = null
    // native-observation-begin:fields
    private var nativeObservation: AppScreenObservation? = null
    private var nativeBoundViewIdentity = 0
    // native-observation-end:fields

    private lateinit var container: FrameLayout
    private lateinit var hostView: TextView
    private lateinit var backButton: TextView
    private lateinit var progress: ProgressBar
    private var webHomeRoot: LinearLayout? = null
    private var webHomeMenu: TextView? = null

    private val mediaConsent: AppScreenMediaConsent by lazy {
        AppScreenMediaConsent(
            current = ::mediaContext,
            prompt = ::promptMedia,
            hasPermission = { checkSelfPermission(it) == PackageManager.PERMISSION_GRANTED },
            askAndroid = { mediaPermissions.launch(it) },
        )
    }
    private val mediaPermissions =
        registerForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { granted ->
            mediaConsent.androidResult(granted)
        }

    private fun mediaContext(): AppScreenMediaConsent.Context? {
        val current = entry ?: return null
        if (!::request.isInitialized || !visible || !resumed || isFinishing || isDestroyed || evicted) return null
        // A Web-home popup inherits its opener's null origin restriction.
        // Legacy installed-app screens keep their existing denial policy.
        if (current.origins != null || current.host !== this || !current.webView.isAttachedToWindow || !current.webView.isShown) return null
        val page = current.webView.url ?: return null
        if (!AppScreenPolicy.isLaunchable(page) || !current.resumeState.canRequestMedia(page)) return null
        val generation = AppScreenProfileData.generation(this, current.profile)
        if (generation < 0 || generation != profileGeneration || AppScreenProfileData.isClearing(current.profile)) return null
        return AppScreenMediaConsent.Context(current.webView, current.profile, generation, current.resumeState.document, page)
    }

    private fun promptMedia(access: AppScreenMediaConsent.Access, allow: () -> Unit, deny: () -> Unit): () -> Unit {
        val resources = access.resources.map {
            if (it == PermissionRequest.RESOURCE_VIDEO_CAPTURE) "カメラ" else "マイク"
        }.joinToString("と")
        val parent = if (access.origin == access.topOrigin) "" else "\n表示中のサイト: ${access.topOrigin}"
        val dialog = AlertDialog.Builder(this)
            .setTitle("${resources}の使用を許可")
            .setMessage("${access.origin} が${resources}へのアクセスを求めています。$parent\nこの要求に許可しますか？")
            .setPositiveButton("許可") { _, _ -> allow() }
            .setNegativeButton("許可しない") { _, _ -> deny() }
            .setOnCancelListener { deny() }
            .create()
        dialog.show()
        return { dialog.dismiss() }
    }

    private val fileSelection: AppScreenFileSelection by lazy {
        AppScreenFileSelection(
            current = ::fileSelectionContext,
            interactive = { visible && resumed },
            launch = { fileChooser.launch(it) },
        )
    }
    private val fileChooser =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            fileSelection.result(pickedFiles(result.resultCode, result.data))
        }
    private val createExportDocument =
        registerForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
            val uri = result.data?.data
            val transfer = blobExport
            if (transfer == null) {
                if (result.resultCode == Activity.RESULT_OK && AppScreenDownloadRules.selectedDocument(uri)) {
                    deleteExportDocument(uri!!)
                }
                return@registerForActivityResult
            }
            transfer.awaitingPicker = false
            if (result.resultCode != Activity.RESULT_OK || !AppScreenDownloadRules.selectedDocument(uri)) {
                cancelBlobExport()
                return@registerForActivityResult
            }
            transfer.documentUri = uri
            // The picker may deliver its result before onResume. No page
            // script or provider write begins until this Activity is active.
            if (resumed) beginBlobTransfer(transfer)
        }

    private fun fileSelectionContext(): AppScreenFileSelection.Context? {
        val current = entry ?: return null
        if (!::request.isInitialized || isFinishing || isDestroyed || evicted) return null
        if (current.host !== this || !current.webView.isAttachedToWindow) return null
        val page = current.webView.url ?: return null
        // Like media consent, require a committed document. A native picker
        // can stop this Activity, so result validation does not require resume.
        if (!AppScreenPolicy.isInScreen(page, current.origins) || !current.resumeState.canRequestMedia(page)) return null
        val generation = AppScreenProfileData.generation(this, current.profile)
        if (generation < 0 || generation != profileGeneration || AppScreenProfileData.isClearing(current.profile)) return null
        return AppScreenFileSelection.Context(current.webView, current.profile, generation, current.resumeState.document, page)
    }

    // native-observation-begin:helpers
    private fun initializeNativeObservation() {
        try {
            val debuggable = applicationInfo.flags and android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE != 0
            if (debuggable) nativeObservation = AppScreenObservation(
                debuggable, android.os.Process.myPid(),
                { SystemClock.elapsedRealtime() },
                { line -> android.util.Log.i(AppScreenObservation.TAG, line) },
            )
        } catch (_: Throwable) { /* Observation is optional, never a functional gate. */ }
    }

    private fun nativeViewIdentity(view: Any): Int = try {
        if (nativeObservation == null) 0 else System.identityHashCode(view)
    } catch (_: Throwable) { 0 }

    private fun nativeRecord(
        stage: AppScreenObservation.Stage,
        subject: AppScreenRegistry.Entry? = entry,
        viewIdentity: Int = nativeBoundViewIdentity,
        logical: AppScreenObservation.Logical = AppScreenObservation.Logical.UNKNOWN,
        backAction: AppScreenObservation.BackAction? = null,
    ) {
        val observer = nativeObservation ?: return
        try {
            observer.record(stage, viewIdentity, subject != null && subject === entry,
                subject?.host === this, profileGeneration, visible, resumed, evicted, logical, backAction)
        } catch (_: Throwable) { /* No view dereference, fallback or retry. */ }
    }

    // native-observation-end:helpers
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        // native-observation-begin:init
        initializeNativeObservation()
        // native-observation-end:init
        val parsed = AppScreenLaunch.parse(this, intent)
        if (parsed == null) {
            if (AppScreenLaunch.isIsolatedAppHomeDocument(intent)) {
                Toast.makeText(this, "この画面を開くには、Takosumiのホームから開き直してください。", Toast.LENGTH_LONG).show()
            }
            finishAndRemoveTask()
            return
        }
        request = parsed
        fileSelection.restoreAwaitingResult(savedInstanceState?.getBoolean(STATE_FILE_PICKER) == true)
        if (refuseWhileClearing()) return
        profileGeneration = AppScreenProfileData.generation(this, parsed.profile)
        val liveProfile = AppScreenRegistry.get(parsed.key)?.profile
        if (!AppScreenProfiles.isSupported(parsed.profile) || (liveProfile != null && liveProfile != parsed.profile)) {
            Toast.makeText(this, "この端末のWeb表示は、分離されたログイン領域に対応していません。", Toast.LENGTH_LONG).show()
            finishAndRemoveTask()
            return
        }
        if (!parsed.popup && !AppScreenPolicy.isInScreen(parsed.url, parsed.origins)) {
            // A Takosumi page outside sign-in (a stale shortcut to the
            // dashboard) never runs in an app screen.
            try {
                BrowserView.open(this, parsed.url, BAR_COLOR)
            } catch (_: Exception) {
                // Nothing else can show it.
            }
            finishAndRemoveTask()
            return
        }
        if (!parsed.popup) AppScreenLaunch.remember(this, parsed)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        val root = buildLayout()
        setContentView(root)
        if (usesCompactControls()) {
            updateWebHomePalette(resources.configuration)
        } else {
            WindowCompat.getInsetsController(window, root).isAppearanceLightStatusBars = false
        }
        onBackPressedDispatcher.addCallback(
            this,
            object : OnBackPressedCallback(true) {
                override fun handleOnBackPressed() = goBackOrLeave()
            },
        )
        val restored = savedInstanceState?.takeIf {
            !request.webHome || (profileGeneration >= 0L && it.getLong(STATE_GENERATION, 0L) == profileGeneration)
        }?.getString(STATE_URL)?.let { restorable(it) }
        val oneShotInstall = request.webHome && !ScreenRequest.isWebHomeUrl(request.url)
        val initialTarget = if (savedInstanceState == null && oneShotInstall) {
            startUrl()
        } else {
            if (oneShotInstall) {
                request = request.copy(url = request.webHomeRootUrl() ?: request.url, resume = true)
                setIntent(AppScreenLaunch.documentIntent(this, request))
            }
            restored ?: startUrl()
        }
        val keep = if (savedInstanceState == null && oneShotInstall) false else keepsLivePage(request)
        if (savedInstanceState == null && oneShotInstall) {
            request = request.copy(url = request.webHomeRootUrl() ?: request.url, resume = true)
            setIntent(AppScreenLaunch.documentIntent(this, request))
        }
        show(target = initialTarget, keepLivePage = keep)
        applyTaskDescription()
        container.post { reportOpened() }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        cancelBlobExport()
        val parsed = AppScreenLaunch.parse(this, intent) ?: return
        if (parsed.key != request.key || parsed.popup || parsed.profile != request.profile) return
        mediaConsent.cancel()
        val keep = keepsLivePage(parsed)
        if (!keep) fileSelection.cancel()
        request = parsed
        val nextTarget = startUrl()
        if (request.webHome && !ScreenRequest.isWebHomeUrl(request.url)) {
            request = request.copy(url = request.webHomeRootUrl() ?: request.url, resume = true)
            setIntent(AppScreenLaunch.documentIntent(this, request))
        } else {
            setIntent(intent)
        }
        show(target = nextTarget, keepLivePage = keep)
        applyTaskDescription()
        reportOpened()
    }

    override fun onStart() {
        super.onStart()
        if (!::request.isInitialized || refuseWhileClearing()) return
        if (!request.webHome && request.profile != AppScreenProfiles.SHARED &&
            AppScreenLaunch.isRetiredIsolatedAppProfile(request.profile)
        ) {
            closeScreen()
            return
        }
        visible = true
        if (evicted || (request.webHome && AppScreenProfileData.generation(this, request.profile) != profileGeneration)) {
            show(target = restorable(lastKnownUrl) ?: startUrl(), keepLivePage = false)
        }
    }

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        if (::request.isInitialized && usesCompactControls()) updateWebHomePalette(newConfig)
    }

    override fun onResume() {
        super.onResume()
        resumed = true
        blobExport?.takeIf { !it.awaitingPicker && it.documentUri != null && it.startedAt == 0L }
            ?.let { beginBlobTransfer(it) }
        mediaConsent.resumed()
        // native-observation-begin:resume
        nativeRecord(AppScreenObservation.Stage.RESUME)
        // native-observation-end:resume
    }

    override fun onPause() {
        resumed = false
        if (blobExport?.awaitingPicker != true) cancelBlobExport()
        mediaConsent.paused()
        super.onPause()
        // native-observation-begin:pause
        nativeRecord(AppScreenObservation.Stage.PAUSE)
        // native-observation-end:pause
    }

    override fun onStop() {
        visible = false
        mediaConsent.cancel()
        entry?.takeIf { it.host === this && !it.destroyed }?.let {
            AppScreenProfileData.persistCookies(applicationContext, it.cookies)
        }
        super.onStop()
    }

    override fun onSaveInstanceState(outState: Bundle) {
        super.onSaveInstanceState(outState)
        if (!::request.isInitialized) return
        outState.putLong(STATE_GENERATION, profileGeneration)
        outState.putBoolean(STATE_FILE_PICKER, fileSelection.awaitingResult)
        if (!request.webHome || (profileGeneration >= 0L && AppScreenProfileData.generation(this, request.profile) == profileGeneration)) {
            restorable(lastKnownUrl)?.let { outState.putString(STATE_URL, it) }
        }
    }

    override fun onDestroy() {
        cancelBlobExport()
        downloadDialog?.dismiss()
        mediaConsent.cancel()
        externalDialog?.dismiss()
        fileSelection.cancel()
        val current = entry
        if (current != null && current.host === this) {
            unbind(current)
            // Closed, swiped away or a finished popup: drop its page. Otherwise
            // (the system recreating the activity) keep it for the next one.
            if (isFinishing) AppScreenRegistry.remove(current.key)
        }
        entry = null
        super.onDestroy()
    }

    /** The registry closed this screen's webview (memory, or a renderer crash). */
    internal fun releaseEvictedWebView(evictedEntry: AppScreenRegistry.Entry) {
        if (entry !== evictedEntry) return
        cancelBlobExport()
        unbind(evictedEntry)
        entry = null
        evicted = true
        if (request.popup) finish()
    }

    /** Another activity took over this webview (same app relaunched). */
    internal fun forgetEntry(moved: AppScreenRegistry.Entry) {
        if (entry === moved) {
            cancelBlobExport()
            mediaConsent.cancel()
            fileSelection.cancel()
            entry = null
        }
    }

    /** Started (visible, even when not focused in split screen). */
    internal fun isVisibleScreen(): Boolean = visible

    /**
     * A page this screen may reload after the system recreated it, a renderer
     * crash or eviction: the app's own origin without credentials (not an
     * OAuth callback whose code is spent, not an Accounts authorize page).
     */
    private fun restorable(url: String): String? =
        url.takeIf { candidate ->
            !request.popup && request.appOrigin?.let { AppScreenRules.isRememberable(candidate, it, request.webHome) } == true
        }

    /** The page to open at: the app's last page when resuming, else its URL. */
    private fun startUrl(): String =
        (if (request.resume && (request.webHome || request.profile == AppScreenProfiles.SHARED))
            AppScreenResume.recall(this, request) else null) ?: request.url

    /**
     * A live page is kept when the app is reopened (resume) or opened again
     * with its own launch URL, for the same (instance, account). A deep link to
     * another page loads that page.
     */
    private fun keepsLivePage(next: ScreenRequest): Boolean {
        val existing = AppScreenRegistry.get(next.key) ?: return false
        if (next.popup) return true
        return existing.scope == next.scope && (next.resume || existing.launchUrl == next.url)
    }

    /**
     * Show this screen's webview. With [keepLivePage] an existing page keeps
     * its state (tapping the app again); anything else (a deep link, a reload
     * after eviction) loads [target].
     */
    private fun show(target: String, keepLivePage: Boolean) {
        if (refuseWhileClearing()) return
        val generation = AppScreenProfileData.generation(this, request.profile)
        val reset = request.webHome && generation != profileGeneration
        if (reset) {
            profileGeneration = generation
            lastKnownUrl = ""
        }
        val nextTarget = if (reset) startUrl() else target
        evicted = false
        val existing = AppScreenRegistry.get(request.key)
        if (request.popup && existing == null) {
            finish()
            return
        }
        val homeUrl = request.webHomeRootUrl() ?: request.url
        val current = existing
            ?: AppScreenRegistry.obtain(this, request.key, request.popup, request.profile).also {
                it.launchUrl = homeUrl
            }
        if (!request.popup) {
            current.origins = request.origins
            current.scope = request.scope
            if (!keepLivePage) current.launchUrl = homeUrl
        }
        bind(current)
        current.title = request.title
        val keptUrl = existing?.webView?.url
        val keep = existing != null && keptUrl != null && keepLivePage && !reset
        if (!request.popup && !keep) {
            if (AppScreenPolicy.isInScreen(nextTarget, current.origins)) current.webView.loadUrl(nextTarget)
            else current.webView.loadUrl(homeUrl)
        } else if (keptUrl != null && !isAllowedCommittedUrl(keptUrl, current.origins)) {
            // A detached page ended up outside the policy (a blocked POST).
            current.webView.loadUrl(
                current.lastUrl.takeIf { AppScreenPolicy.isInScreen(it, current.origins) }
                    ?: if (request.popup) "about:blank" else homeUrl,
            )
        }
        updateBar(current.webView.url ?: target)
    }

    private fun bind(current: AppScreenRegistry.Entry) {
        if (entry === current && current.host === this) return
        entry?.let { if (it.host === this) unbind(it) }
        current.host?.takeIf { it !== this }?.forgetEntry(current)
        val webView = current.webView
        // native-observation-begin:bind-enter
        val nativeViewId = nativeViewIdentity(webView)
        nativeRecord(AppScreenObservation.Stage.BIND_ENTER, current, nativeViewId)
        // native-observation-end:bind-enter
        (webView.parent as? ViewGroup)?.removeView(webView)
        current.context.baseContext = this
        current.host = this
        webView.webViewClient = ScreenClient(current)
        webView.webChromeClient = ScreenChromeClient(current)
        webView.setDownloadListener { url, _, disposition, mime, length ->
            // A page cannot keep raising download prompts.
            val now = SystemClock.elapsedRealtime()
            if (now - lastDownloadPromptAt >= DOWNLOAD_PROMPT_COOLDOWN_MS) {
                lastDownloadPromptAt = now
                offerDownload(current, url, disposition, mime, length)
            }
        }
        container.addView(
            webView,
            FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT,
            ),
        )
        // native-observation-begin:add-return
        nativeRecord(AppScreenObservation.Stage.ADD_RETURN, current, nativeViewId, AppScreenObservation.Logical.ADD_RETURN)
        // native-observation-end:add-return
        entry = current
        // native-observation-begin:bind-return
        nativeBoundViewIdentity = nativeViewId
        nativeRecord(AppScreenObservation.Stage.BIND_RETURN, current, nativeViewId)
        // native-observation-end:bind-return
    }

    private fun unbind(current: AppScreenRegistry.Entry) {
        cancelBlobExport()
        mediaConsent.cancel()
        fileSelection.cancel()
        val webView = current.webView
        // native-observation-begin:unbind-enter
        val nativeViewId = nativeBoundViewIdentity
        nativeRecord(AppScreenObservation.Stage.UNBIND_ENTER, current, nativeViewId)
        // native-observation-end:unbind-enter
        container.removeView(webView)
        // native-observation-begin:remove-return
        nativeRecord(AppScreenObservation.Stage.REMOVE_RETURN, current, nativeViewId, AppScreenObservation.Logical.REMOVE_RETURN)
        // native-observation-end:remove-return
        webView.webViewClient = current.detachedClient
        webView.webChromeClient = null
        webView.setDownloadListener(null)
        current.host = null
        current.context.baseContext = applicationContext
        // native-observation-begin:unbind-return
        if (current === entry) nativeBoundViewIdentity = 0
        nativeRecord(AppScreenObservation.Stage.UNBIND_RETURN, current, nativeViewId)
        // native-observation-end:unbind-return
    }

    private fun goBackOrLeave() {
        val webView = entry?.webView
        // native-observation-begin:system-back-prefix
        val nativeSubject = entry
        val nativeViewId = nativeBoundViewIdentity
        nativeRecord(AppScreenObservation.Stage.BACK_ENTER, nativeSubject, nativeViewId)
        // native-observation-end:system-back-prefix
        val canGoBack = webView?.canGoBack()
        when {
            canGoBack == true -> webView?.goBack()
            request.popup -> closeScreen()
            // Keep the page and its Recents entry, as a browser tab would.
            else -> moveTaskToBack(true)
        }
        // native-observation-begin:system-back-suffix
        nativeRecord(AppScreenObservation.Stage.BACK_RETURN, nativeSubject, nativeViewId,
            backAction = AppScreenObservation.backReturned(canGoBack))
        // native-observation-end:system-back-suffix
    }

    private fun refuseWhileClearing(): Boolean {
        if (!AppScreenProfileData.isClearing(request.profile)) return false
        Toast.makeText(this, "この接続先の保存データを消去しています。完了してから開いてください。", Toast.LENGTH_LONG).show()
        finishAndRemoveTask()
        return true
    }

    private fun closeScreen() {
        cancelBlobExport()
        mediaConsent.cancel()
        fileSelection.cancel()
        if (request.popup) finish() else finishAndRemoveTask()
    }

    internal fun retireIsolatedAppHome(profile: String, scope: String) {
        if (::request.isInitialized && !request.webHome && !request.popup &&
            request.profile == profile && request.scope == scope
        ) closeScreen()
    }

    private fun switchApps() {
        val launch = packageManager.getLaunchIntentForPackage(packageName) ?: return
        launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        startActivity(launch)
    }

    /**
     * The app itself, as a shortcut or the chooser opens it: its own launch
     * URL (not a deep-linked page inside it), reopening at its last page.
     */
    private fun appRequest(): ScreenRequest =
        request.copy(
            url = entry?.launchUrl?.takeIf { AppScreenPolicy.isLaunchable(it) } ?: request.url,
            resume = true,
        )

    private fun reportOpened() {
        if (!request.popup) AppScreenShortcuts.reportOpened(this, appRequest())
    }

    private fun rememberUrl(url: String?) {
        val current = entry ?: return
        if (url != null && AppScreenPolicy.isInScreen(url, current.origins)) {
            lastKnownUrl = url
            current.lastUrl = url
            // Only an app opened as itself (tile, recent, shortcut) keeps its
            // last page; a deep-linked page never becomes it.
            if (!request.popup && request.resume &&
                (request.webHome || request.profile == AppScreenProfiles.SHARED)
            ) AppScreenResume.record(this, request, url, profileGeneration)
        }
    }

    private fun usesCompactControls(): Boolean =
        !request.popup && (request.webHome || ScreenRequest.isIsolatedAppHome(request.key, request.profile, request.scope))

    private fun updateBar(url: String?) {
        if (usesCompactControls()) return
        val host = AppScreenPolicy.displayHost(url)
        val secure = url?.startsWith("https://", ignoreCase = true) == true
        hostView.text = if (secure) "🔒 $host" else host
        hostView.contentDescription = "表示中のサイト $host"
        val canGoBack = entry?.webView?.canGoBack() == true
        backButton.isEnabled = canGoBack
        backButton.alpha = if (canGoBack) 1f else 0.35f
    }

    private fun goToWebHome() {
        if (request.popup || !request.webHome) return
        val current = entry ?: return
        val homeUrl = request.webHomeRootUrl() ?: request.url
        // Keep an already successful root document and its in-page state.
        // An unfinished or failed initial root load must still be retried.
        if (current.webView.url == homeUrl && !current.failedHomeDocument &&
            current.resumeState.canRemember(homeUrl)) return
        current.webView.loadUrl(homeUrl)
    }

    private fun applyTaskDescription() {
        if (request.popup) return
        val label = request.title.ifBlank { AppScreenPolicy.displayHost(request.url) }
        val icon = AppScreenIcons.load(this, request.key)
        // TaskDescription.Builder takes only resource icons; the app's icon is a
        // bitmap drawn at runtime, which only this constructor accepts.
        @Suppress("DEPRECATION")
        setTaskDescription(ActivityManager.TaskDescription(label, icon, BAR_COLOR))
    }

    internal fun screenMenu(anchor: View): PopupMenu {
        val menu = PopupMenu(this, anchor)
        if (usesCompactControls()) {
            val page = entry?.let { current ->
                current.webView.url?.takeIf {
                    AppScreenPolicy.isInScreen(it, current.origins) && current.resumeState.canRequestMedia(it)
                } ?: current.lastUrl.takeIf { AppScreenPolicy.isInScreen(it, current.origins) }
            } ?: request.url
            val site = AppScreenPolicy.displayHost(page)
            menu.menu.add(0, MENU_SITE, 0, "表示中のサイト: $site").isEnabled = false
        }
        if (usesCompactControls()) {
            menu.menu.add(0, MENU_HOME, 1, "Takosumiホーム")
            menu.menu.add(0, MENU_RELOAD, 1, "再読み込み")
        }
        menu.menu.add(0, MENU_SHARE, 1, "共有")
        menu.menu.add(0, MENU_BROWSER_VIEW, 1, "アプリ内ブラウザで開く")
        menu.menu.add(0, MENU_BROWSER, 2, "外部ブラウザで開く")
        val client = request.client.takeUnless { request.popup }
        if (client != null) {
            menu.menu.add(0, MENU_CLIENT, 3, if (client.verified) "${client.name}で開く" else "${client.name}で開く…")
        }
        if (!request.popup && !request.webHome) menu.menu.add(0, MENU_CHOOSE, 4, "開き方を変える")
        if (!request.popup && (request.webHome || request.profile == AppScreenProfiles.SHARED) &&
            AppScreenShortcuts.isPinSupported(this)
        ) {
            menu.menu.add(0, MENU_PIN, 5, "ホーム画面に追加")
        }
        menu.menu.add(0, MENU_SWITCH, 6, if (request.webHome) "接続先を切り替える" else "アプリを切り替える")
        menu.menu.add(0, MENU_CLOSE, 7, "閉じる")
        menu.setOnMenuItemClickListener { item ->
            when (item.itemId) {
                MENU_HOME -> if (request.webHome) goToWebHome() else switchApps()
                MENU_RELOAD -> entry?.webView?.reload()
                MENU_SHARE -> share()
                MENU_BROWSER_VIEW -> openBrowserView(AppScreenRules.shareable(currentUrl() ?: appRequest().url))
                MENU_BROWSER -> currentUrl()?.let { openInBrowser(AppScreenRules.shareable(it)) }
                MENU_CLIENT -> client?.let { openClient(it) }
                MENU_CHOOSE -> askShell(AppScreenActions.CHANGE)
                MENU_PIN -> pinShortcut()
                MENU_SWITCH -> switchApps()
                MENU_CLOSE -> closeScreen()
            }
            true
        }
        return menu
    }

    /**
     * 「{name}で開く」: a verified app opens directly; a missing one, or an
     * unverified one (which must be confirmed with its real destination
     * shown), goes to the shell's chooser.
     */
    private fun openClient(client: BannerClient) {
        val packageName = client.packageName
        if (!client.verified || packageName == null) {
            askShell(AppScreenActions.UNVERIFIED)
            return
        }
        val result = AppClientLauncher.open(this, packageName, client.appLink, client.open)
        if (result != AppClientLauncher.OPENED) askShell(AppScreenActions.NOT_INSTALLED)
    }

    /** Leave the chooser for this app to the shell and bring it forward. */
    private fun askShell(reason: String) {
        try {
            AppScreenActions.request(this, PendingAction(request.key, appRequest().url, reason))
        } catch (_: Exception) {
            Toast.makeText(this, "Takosumiを開けませんでした", Toast.LENGTH_SHORT).show()
        }
    }

    /**
     * A main-frame page outside this screen's origins. Opened in the browser
     * view at once; without a user gesture (a redirect, a script) at most once
     * every few seconds, so a page cannot keep popping it up.
     */
    internal fun handOffToBrowserView(url: String, userGesture: Boolean) {
        if (isFinishing) return
        val now = SystemClock.elapsedRealtime()
        if (!userGesture && now - lastBrowserViewAt < BROWSER_VIEW_COOLDOWN_MS) return
        lastBrowserViewAt = now
        openBrowserView(url)
    }

    private fun openInBrowser(url: String) {
        try {
            BrowserView.openInBrowser(this, url)
        } catch (_: Exception) {
            Toast.makeText(this, "開けるブラウザがありません", Toast.LENGTH_SHORT).show()
        }
    }

    private fun openBrowserView(url: String) {
        if (!AppScreenPolicy.isLaunchable(url)) return
        try {
            BrowserView.open(this, url, BAR_COLOR)
        } catch (_: Exception) {
            Toast.makeText(this, "開けるブラウザがありません", Toast.LENGTH_SHORT).show()
        }
    }

    /**
     * A request to another origin that cannot be handed over as a link (a form
     * POST). It was refused; offer to continue from this page in the browser
     * view, where the person can repeat it.
     */
    internal fun offerBrowserViewForPage(blockedUrl: String) {
        if (externalDialog?.isShowing == true || isFinishing) return
        if (SystemClock.elapsedRealtime() - lastExternalDeclinedAt < PROMPT_COOLDOWN_MS) return
        val page = AppScreenRules.shareable(currentUrl() ?: appRequest().url)
        val host = AppScreenPolicy.displayHost(blockedUrl).ifEmpty { "ほかのサイト" }
        var opened = false
        externalDialog = AlertDialog.Builder(this)
            .setTitle("ブラウザの画面で続ける")
            .setMessage("$host への送信は Takosumi の中ではできません。このページをブラウザの画面で開いて続けますか？")
            .setNegativeButton("キャンセル", null)
            .setPositiveButton("ブラウザの画面で開く") { _, _ ->
                opened = true
                openBrowserView(page)
            }
            .setOnDismissListener {
                if (!opened) lastExternalDeclinedAt = SystemClock.elapsedRealtime()
            }
            .show()
    }

    private fun currentUrl(): String? =
        entry?.webView?.url?.takeIf { AppScreenPolicy.isInScreen(it, entry?.origins) }

    private fun share() {
        // Never a spent OAuth code or a token from the page's URL.
        val url = currentUrl()?.let { AppScreenRules.shareable(it) } ?: return
        val send = Intent(Intent.ACTION_SEND).apply {
            type = "text/plain"
            putExtra(Intent.EXTRA_TEXT, url)
            entry?.webView?.title?.let { putExtra(Intent.EXTRA_SUBJECT, it) }
        }
        startActivity(Intent.createChooser(send, null))
    }

    private fun pinShortcut() {
        val requested = try {
            AppScreenShortcuts.requestPin(this, appRequest())
        } catch (_: Exception) {
            false
        }
        Toast.makeText(
            this,
            if (requested) "ホーム画面への追加を確認してください" else "このホームアプリは追加に対応していません",
            Toast.LENGTH_SHORT,
        ).show()
    }

    private fun exportContextMatches(transfer: BlobExport, requireForeground: Boolean = true): Boolean {
        val current = entry ?: return false
        if (blobExport !== transfer || current !== transfer.owner || current.host !== this ||
            !::request.isInitialized || request.popup || request.webHome || isFinishing || isDestroyed || evicted ||
            current.webView.url != transfer.page || !current.webView.isAttachedToWindow ||
            current.resumeState.document != transfer.document || !current.resumeState.canRequestMedia(transfer.page) ||
            AppScreenProfileData.isClearing(current.profile) ||
            AppScreenProfileData.generation(this, current.profile) != transfer.generation ||
            !AppScreenDownloadRules.sameOriginBlob(transfer.url, transfer.page, request.url)
        ) return false
        return !requireForeground || (visible && resumed && current.webView.isShown)
    }

    private fun offerDownload(
        current: AppScreenRegistry.Entry,
        url: String,
        disposition: String?,
        mime: String?,
        length: Long,
    ) {
        if (url.startsWith("blob:", ignoreCase = true)) {
            if (blobExport != null || downloadDialog?.isShowing == true) return
            val page = current.webView.url
            if (page == null || current !== entry || current.host !== this || !visible || !resumed ||
                request.popup || request.webHome || !current.resumeState.canRequestMedia(page) ||
                !AppScreenDownloadRules.sameOriginBlob(url, page, request.url) ||
                AppScreenProfileData.isClearing(current.profile) ||
                AppScreenProfileData.generation(this, current.profile) != profileGeneration ||
                length > AppScreenDownloadRules.MAX_BYTES
            ) {
                Toast.makeText(this, "このファイルはこの画面から保存できません", Toast.LENGTH_LONG).show()
                return
            }
            val transfer = BlobExport(
                current, profileGeneration, current.resumeState.document, page, url,
                AppScreenDownloadRules.fileName(disposition), AppScreenDownloadRules.mime(mime),
            )
            blobExport = transfer
            downloadDialog = AlertDialog.Builder(this)
                .setTitle("ファイルを保存")
                .setMessage("${transfer.name} を保存しますか？（最大16 MB）")
                .setNegativeButton("キャンセル") { _, _ -> cancelBlobExport() }
                .setPositiveButton("保存先を選ぶ") { _, _ ->
                    if (!exportContextMatches(transfer)) {
                        cancelBlobExport()
                        return@setPositiveButton
                    }
                    val intent = Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
                        addCategory(Intent.CATEGORY_OPENABLE)
                        type = transfer.mime
                        putExtra(Intent.EXTRA_TITLE, transfer.name)
                    }
                    transfer.awaitingPicker = true
                    try {
                        createExportDocument.launch(intent)
                    } catch (_: Exception) {
                        cancelBlobExport()
                        Toast.makeText(this, "保存先を選べませんでした", Toast.LENGTH_LONG).show()
                    }
                }
                .setOnCancelListener { cancelBlobExport() }
                .show()
            return
        }
        if (url.startsWith("https://", ignoreCase = true)) {
            // DownloadListener does not supply the original response, request
            // method or authenticated body. Opening the link elsewhere is an
            // explicit separate browser action, not an in-session save.
            if (externalDialog?.isShowing == true) return
            externalDialog = AlertDialog.Builder(this)
                .setTitle("この画面では保存できません")
                .setMessage("このファイルは別のブラウザで開けます。ログイン状態が異なる場合があります。\n\n$url")
                .setNegativeButton("キャンセル", null)
                .setPositiveButton("外部ブラウザで開く") { _, _ -> openExternally(url) }
                .show()
            return
        }
        Toast.makeText(this, "このファイルはこの画面から保存できません", Toast.LENGTH_LONG).show()
    }

    private fun beginBlobTransfer(transfer: BlobExport) {
        if (transfer.startedAt != 0L || transfer.documentUri == null) return
        if (!exportContextMatches(transfer)) {
            cancelBlobExport()
            return
        }
        transfer.startedAt = SystemClock.elapsedRealtime()
        val reader = AppScreenBlobReader(
            transfer.owner.webView, transfer.url, transfer.page, request.url, transfer.token,
            valid = { exportContextMatches(transfer) },
            complete = { data -> saveBlobExport(transfer, data) },
            failed = { failBlobExport(transfer) },
        )
        transfer.reader = reader
        reader.start()
    }

    private fun saveBlobExport(transfer: BlobExport, data: ByteArray) {
        val uri = transfer.documentUri ?: return failBlobExport(transfer)
        if (!exportContextMatches(transfer)) return failBlobExport(transfer)
        transfer.writing = true
        Thread {
            val written = try {
                AppScreenDownloadRules.writeExportStream(
                    contentResolver.openOutputStream(uri, "w"),
                    data,
                ) { transfer.canceled.get() }
            } catch (_: Exception) {
                false /* The owned partial document is removed below. */
            }
            if (!written || transfer.canceled.get()) deleteExportDocument(uri)
            runOnUiThread {
                if (blobExport === transfer) {
                    blobExport = null
                    if (written && !transfer.canceled.get() && exportCompletedContext(transfer)) {
                        Toast.makeText(this, "保存しました", Toast.LENGTH_SHORT).show()
                    } else {
                        if (written) deleteExportDocument(uri)
                        Toast.makeText(this, "保存できませんでした", Toast.LENGTH_LONG).show()
                    }
                }
            }
        }.start()
    }

    private fun exportCompletedContext(transfer: BlobExport): Boolean =
        !isFinishing && !isDestroyed && visible && resumed && entry === transfer.owner &&
            transfer.owner.host === this && transfer.owner.webView.url == transfer.page &&
            transfer.owner.resumeState.document == transfer.document &&
            !AppScreenProfileData.isClearing(transfer.owner.profile) &&
            AppScreenProfileData.generation(this, transfer.owner.profile) == transfer.generation

    private fun failBlobExport(transfer: BlobExport) {
        if (blobExport !== transfer) return
        cancelBlobExport()
        if (visible && resumed && !isFinishing) {
            Toast.makeText(this, "ファイルを保存できませんでした", Toast.LENGTH_LONG).show()
        }
    }

    private fun cancelBlobExport() {
        val transfer = blobExport ?: return
        blobExport = null
        transfer.canceled.set(true)
        transfer.reader?.cancel()
        downloadDialog?.dismiss()
        downloadDialog = null
        if (!transfer.writing) transfer.documentUri?.let { deleteExportDocument(it) }
    }

    private fun deleteExportDocument(uri: Uri) {
        if (!AppScreenDownloadRules.selectedDocument(uri)) return
        try { contentResolver.delete(uri, null, null) } catch (_: Exception) { /* Provider may deny cleanup. */ }
    }

    /**
     * Ask before leaving the app. Without a user gesture, a page that was just
     * declined cannot ask again for a few seconds (no prompt loops).
     */
    internal fun confirmExternal(
        url: String,
        insecureHttp: Boolean = false,
        download: Boolean = false,
        userGesture: Boolean,
    ) {
        if (externalDialog?.isShowing == true || isFinishing) return
        if (!userGesture && SystemClock.elapsedRealtime() - lastExternalDeclinedAt < PROMPT_COOLDOWN_MS) {
            return
        }
        val decision = AppScreenPolicy.decide(url, mainFrame = true)
        if (decision.kind == NavigationKind.BLOCK) return
        if (download && decision.kind != NavigationKind.IN_APP && !decision.insecureHttp) return
        val host = AppScreenPolicy.displayHost(entry?.webView?.url).ifEmpty { "このページ" }
        val message = when {
            download -> "$host のファイルをブラウザで開きますか？\n\n$url"
            insecureHttp -> "このページは https ではないため、Takosumi の中では開けません。ブラウザで開きますか？\n\n$url"
            else -> "$host が外部のアプリを開こうとしています。開きますか？\n\n$url"
        }
        var opened = false
        externalDialog = AlertDialog.Builder(this)
            .setTitle("外部で開く")
            .setMessage(message)
            .setNegativeButton("キャンセル", null)
            .setPositiveButton("開く") { _, _ ->
                opened = true
                openExternally(url)
            }
            .setOnDismissListener {
                if (!opened) lastExternalDeclinedAt = SystemClock.elapsedRealtime()
            }
            .show()
    }

    private fun openExternally(url: String) {
        val intent = if (url.startsWith("intent:", ignoreCase = true)) {
            try {
                Intent.parseUri(url, Intent.URI_INTENT_SCHEME)
            } catch (_: Exception) {
                null
            }
        } else {
            Intent(Intent.ACTION_VIEW, Uri.parse(url))
        } ?: return
        // A page must not reach Takosumi Mobile itself (forged OIDC callbacks,
        // app-screen or connect links) through an intent: URI.
        if (intent.scheme?.equals(SHELL_SCHEME, ignoreCase = true) == true ||
            intent.`package` == packageName
        ) {
            return
        }
        // As browsers do: only browsable activities, no explicit target, no
        // URI permission grants carried over from the page.
        intent.addCategory(Intent.CATEGORY_BROWSABLE)
        intent.component = null
        intent.selector = null
        intent.clipData = null
        intent.flags = Intent.FLAG_ACTIVITY_NEW_TASK
        val ownHandler = try {
            packageManager.queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY)
                .any { it.activityInfo?.packageName == packageName }
        } catch (_: Exception) {
            true
        }
        if (ownHandler) return
        try {
            startActivity(intent)
        } catch (_: ActivityNotFoundException) {
            val fallback = intent.getStringExtra("browser_fallback_url")
            if (fallback != null && AppScreenPolicy.isInScreen(fallback, entry?.origins)) {
                entry?.webView?.loadUrl(fallback)
            } else if (fallback != null && AppScreenPolicy.isLaunchable(fallback)) {
                handOffToBrowserView(fallback, userGesture = true)
            } else {
                Toast.makeText(this, "開けるアプリがありません", Toast.LENGTH_SHORT).show()
            }
        } catch (_: SecurityException) {
            Toast.makeText(this, "開けるアプリがありません", Toast.LENGTH_SHORT).show()
        }
    }

    /**
     * Files picked for `<input type=file>`. Only content URIs from other apps'
     * providers are passed on, so a picker cannot hand back this app's own
     * private files for upload. Multiple selections come through ClipData.
     */
    private fun pickedFiles(resultCode: Int, data: Intent?): Array<Uri>? {
        if (resultCode != Activity.RESULT_OK || data == null) return null
        val candidates = mutableListOf<Uri>()
        data.data?.let { candidates.add(it) }
        data.clipData?.let { clip ->
            for (index in 0 until clip.itemCount) clip.getItemAt(index).uri?.let { candidates.add(it) }
        }
        val accepted = candidates.distinct().filter { uri ->
            if (uri.scheme != ContentResolver.SCHEME_CONTENT) return@filter false
            val authority = uri.authority ?: return@filter false
            val provider = try {
                packageManager.resolveContentProvider(authority, 0)
            } catch (_: Exception) {
                null
            }
            provider != null && provider.packageName != packageName
        }
        return if (accepted.isEmpty()) null else accepted.toTypedArray()
    }

    /** A popup's first main-frame navigation: where window.open sent it. */
    private fun isPopupTarget(): Boolean {
        val current = entry ?: return false
        if (!current.popup || current.popupTargetDecided) return false
        current.popupTargetDecided = true
        // window.open(url) navigates at once; a document-written popup's first
        // navigation is a later tap on its content and must not close it.
        return SystemClock.elapsedRealtime() - current.createdAt < POPUP_TARGET_WINDOW_MS &&
            current.webView.url.let { it == null || it == "about:blank" } &&
            !current.webView.canGoBack()
    }

    private inner class ScreenClient(private val bound: AppScreenRegistry.Entry) : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
            val url = request.url.toString()
            val decision = AppScreenPolicy.decide(url, request.isForMainFrame, bound.origins)
            val popupTarget = request.isForMainFrame && view === entry?.webView && isPopupTarget()
            if (decision.kind == NavigationKind.IN_APP) return false
            if (request.isForMainFrame && view === entry?.webView) {
                if (popupTarget) {
                    // A target=_blank / window.open to another origin, tel:,
                    // http: and the like: hand it over from the opener and drop
                    // the empty popup.
                    val opener = AppScreenRegistry.openerHost(this@AppScreenActivity.request.key)
                    when (decision.kind) {
                        NavigationKind.EXTERNAL_CONFIRM -> opener?.confirmExternal(
                            url,
                            insecureHttp = decision.insecureHttp,
                            userGesture = request.hasGesture(),
                        )
                        NavigationKind.BROWSER_VIEW ->
                            (opener ?: this@AppScreenActivity).handOffToBrowserView(url, request.hasGesture())
                        else -> Unit
                    }
                    closeScreen()
                } else {
                    when (decision.kind) {
                        NavigationKind.EXTERNAL_CONFIRM -> confirmExternal(
                            url,
                            insecureHttp = decision.insecureHttp,
                            userGesture = request.hasGesture(),
                        )
                        NavigationKind.BROWSER_VIEW -> handOffToBrowserView(url, request.hasGesture())
                        else -> Unit
                    }
                }
            }
            return true
        }

        /**
         * POSTs and their redirects never reach shouldOverrideUrlLoading; refuse
         * any main-frame request that is not https, or not on this screen's
         * origins, before it loads.
         */
        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? {
            if (!request.isForMainFrame) return null
            val url = request.url.toString()
            if (request.url.scheme?.lowercase() != "https") return blockedResponse()
            val origins = bound.origins ?: return null
            if (AppScreenPolicy.decide(url, mainFrame = true, origins).kind == NavigationKind.IN_APP) return null
            view.post { if (view === entry?.webView) offerBrowserViewForPage(url) }
            return blockedResponse()
        }

        override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
            if (view !== entry?.webView) return
            cancelBlobExport()
            if (bound.isWebHomeRoot(url)) {
                bound.failedHomeDocument = false
            }
            // native-observation-begin:page_start
            nativeRecord(AppScreenObservation.Stage.PAGE_START, bound, nativeViewIdentity(view))
            // native-observation-end:page_start
            mediaConsent.cancel()
            fileSelection.cancel()
            bound.resumeState.started(url)
            if (url != null && !isAllowedCommittedUrl(url, bound.origins)) {
                // Something reached the main frame without passing the policy.
                bound.resumeState.failed(url)
                view.stopLoading()
                leavePage(view, url, offerOnly = true)
                return
            }
            progress.visibility = View.VISIBLE
            updateBar(url)
        }

        override fun onPageFinished(view: WebView, url: String?) {
            if (view !== entry?.webView) return
            // native-observation-begin:page_finish
            nativeRecord(AppScreenObservation.Stage.PAGE_FINISH, bound, nativeViewIdentity(view))
            // native-observation-end:page_finish
            progress.visibility = View.INVISIBLE
            if (url != null && !isAllowedCommittedUrl(url, bound.origins)) {
                leavePage(view, url, offerOnly = false)
                return
            }
            // A stale completion must not qualify a newer provisional page.
            if (url != view.url) return
            bound.resumeState.finished(url)
            if (url != null && bound.resumeState.canRemember(url)) rememberUrl(url)
            updateBar(url)
        }

        override fun onPageCommitVisible(view: WebView, url: String?) {
            // native-observation-begin:page-commit
            if (view === entry?.webView) nativeRecord(AppScreenObservation.Stage.PAGE_COMMIT, bound, nativeViewIdentity(view))
            // native-observation-end:page-commit
            if (view === entry?.webView && url == view.url) bound.resumeState.committed(url)
        }

        override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
            // Subresources and rendered HTTP error responses do not turn a
            // successful main document into a failed navigation.
            if (view === entry?.webView && request.isForMainFrame) {
                cancelBlobExport()
                if (bound.isWebHomeRoot(request.url.toString())) {
                    bound.failedHomeDocument = true
                }
                if (request.url.toString() == view.url) {
                    mediaConsent.cancel()
                    fileSelection.cancel()
                }
                bound.resumeState.failed(request.url.toString())
            }
        }

        override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, errorResponse: WebResourceResponse) {
            if (view === entry?.webView && request.isForMainFrame &&
                bound.isWebHomeRoot(request.url.toString()) &&
                errorResponse.statusCode >= 400) {
                bound.failedHomeDocument = true
            }
        }

        /**
         * Also the URL changes of a single-page app (`history.pushState`),
         * which no navigation callback sees: the Takosumi sign-in screen is
         * the dashboard's app and could move to the dashboard in place.
         */
        override fun doUpdateVisitedHistory(view: WebView, url: String?, isReload: Boolean) {
            if (view !== entry?.webView) return
            if (blobExport?.page != url) cancelBlobExport()
            mediaConsent.pageChanged(url)
            fileSelection.pageChanged(url)
            if (url != null && !isAllowedCommittedUrl(url, bound.origins)) {
                leavePage(view, url, offerOnly = false)
                return
            }
            // History notifications may precede onPageStarted. Defer until
            // the native turn has settled, without retaining the Activity/view.
            val target = WeakReference(view)
            val owner = WeakReference(this@AppScreenActivity)
            val state = bound.resumeState
            view.post {
                val activity = owner.get() ?: return@post
                val current = target.get() ?: return@post
                if (current === activity.entry?.webView && current.progress == 100 &&
                    url != null && url == current.url && state.canRemember(url)
                ) activity.rememberUrl(url)
            }
            updateBar(url)
        }

        /**
         * Leave a page the screen does not show: hand it over (browser view or
         * the OS) and go back to the last page that was allowed.
         */
        private fun leavePage(view: WebView, url: String, offerOnly: Boolean) {
            val decision = AppScreenPolicy.decide(url, mainFrame = true, bound.origins)
            when (decision.kind) {
                NavigationKind.EXTERNAL_CONFIRM ->
                    confirmExternal(url, insecureHttp = decision.insecureHttp, userGesture = false)
                NavigationKind.BROWSER_VIEW ->
                    if (offerOnly) offerBrowserViewForPage(url) else handOffToBrowserView(url, userGesture = false)
                else -> Unit
            }
            when {
                view.canGoBack() -> view.goBack()
                this@AppScreenActivity.request.popup -> closeScreen()
                else -> view.loadUrl(restorable(lastKnownUrl) ?: this@AppScreenActivity.request.url)
            }
        }

        override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
            if (view === entry?.webView) {
                cancelBlobExport()
                mediaConsent.cancel()
                fileSelection.cancel()
                if (bound.isWebHomeRoot(error.url)) bound.failedHomeDocument = true
                // This callback has no main-frame flag. Conservatively keep
                // the last successful metadata even if a subframe failed TLS.
                bound.resumeState.failed(error.url)
            }
            handler.cancel()
        }

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            val current = AppScreenRegistry.findByWebView(view)
            if (current == null) {
                (view.parent as? ViewGroup)?.removeView(view)
                view.destroy()
                return true
            }
            if (current === entry) {
                // native-observation-begin:render-gone
                nativeRecord(AppScreenObservation.Stage.RENDER_GONE, current, nativeBoundViewIdentity)
                // native-observation-end:render-gone
                unbind(current)
                entry = null
            }
            AppScreenRegistry.removeCrashed(current.key)
            if (current.key == this@AppScreenActivity.request.key) {
                when {
                    this@AppScreenActivity.request.popup -> finish()
                    visible -> show(target = restorable(lastKnownUrl) ?: startUrl(), keepLivePage = false)
                    else -> evicted = true
                }
            }
            return true
        }
    }

    private inner class ScreenChromeClient(private val bound: AppScreenRegistry.Entry) : WebChromeClient() {
        override fun onCreateWindow(
            view: WebView,
            isDialog: Boolean,
            isUserGesture: Boolean,
            resultMsg: Message,
        ): Boolean {
            if (!isUserGesture) return false
            val transport = resultMsg.obj as? WebView.WebViewTransport ?: return false
            val current = entry?.takeIf { it.webView === view } ?: return false
            val key = "popup:${UUID.randomUUID()}"
            val popup = AppScreenRegistry.obtainPopup(this@AppScreenActivity, key, current)
            popup.webView.webViewClient = PopupPrebindClient(popup)
            transport.webView = popup.webView
            resultMsg.sendToTarget()
            startActivity(AppScreenLaunch.popupIntent(this@AppScreenActivity, key, request.title))
            return true
        }

        override fun onCloseWindow(window: WebView) {
            if (window === entry?.webView) closeScreen()
        }

        override fun onProgressChanged(view: WebView, newProgress: Int) {
            if (view !== entry?.webView) return
            progress.progress = newProgress
            progress.visibility = if (newProgress in 1..99) View.VISIBLE else View.INVISIBLE
        }

        override fun onShowFileChooser(
            webView: WebView,
            filePathCallback: ValueCallback<Array<Uri>>,
            fileChooserParams: FileChooserParams,
        ): Boolean {
            fileSelection.begin(webView, filePathCallback) { fileChooserParams.createIntent() }
            // Every branch either completes or retains the callback. Returning
            // false after answering would also ask WebView to cancel it.
            return true
        }

        override fun onPermissionRequest(request: PermissionRequest) {
            mediaConsent.begin(request, bound.webView)
        }

        override fun onPermissionRequestCanceled(request: PermissionRequest) {
            mediaConsent.canceledByWebView(request)
        }

        override fun onGeolocationPermissionsShowPrompt(
            origin: String,
            callback: GeolocationPermissions.Callback,
        ) {
            callback.invoke(origin, false, false)
        }
    }

    private fun buildLayout(): View {
        val compact = usesCompactControls()
        val dark = compact && isWebHomeDark()
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundColor(if (dark || !compact) BAR_COLOR else Color.WHITE)
        }
        progress = ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal).apply {
            max = 100
            isIndeterminate = false
            visibility = View.INVISIBLE
        }
        container = FrameLayout(this).apply { setBackgroundColor(if (dark) BAR_COLOR else Color.WHITE) }
        if (compact) {
            webHomeRoot = root
            val content = FrameLayout(this).apply {
                addView(container, FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT,
                ))
                addView(progress, FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, dp(2), Gravity.TOP,
                ))
            }
            val menu = barButton("⋮", "メニュー") { screenMenu(it).show() }.apply {
                elevation = dp(2).toFloat()
            }
            webHomeMenu = menu
            content.addView(menu, FrameLayout.LayoutParams(dp(48), dp(48), Gravity.TOP or Gravity.END).apply {
                topMargin = dp(8)
                marginEnd = dp(8)
            })
            root.addView(content, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        } else {
            val bar = LinearLayout(this).apply {
                orientation = LinearLayout.HORIZONTAL
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(4), 0, dp(4), 0)
            }
            bar.addView(barButton("✕", "閉じる") { closeScreen() })
            hostView = TextView(this).apply {
                setTextColor(FOREGROUND)
                setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
                typeface = Typeface.DEFAULT_BOLD
                isSingleLine = true
                ellipsize = TextUtils.TruncateAt.START
                gravity = Gravity.CENTER_VERTICAL
                setPadding(dp(6), 0, dp(6), 0)
            }
            bar.addView(hostView, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.MATCH_PARENT, 1f))
            backButton = barButton("‹", "戻る") {
                // native-observation-begin:back-prefix
                val nativeSubject = entry
                val nativeViewId = nativeBoundViewIdentity
                nativeRecord(AppScreenObservation.Stage.BACK_ENTER, nativeSubject, nativeViewId)
                // native-observation-end:back-prefix
                var nativeCanGoBack: Boolean? = null
                entry?.webView?.takeIf {
                    it.canGoBack().also { value -> nativeCanGoBack = value }
                }?.goBack()
                // native-observation-begin:back-suffix
                nativeRecord(AppScreenObservation.Stage.BACK_RETURN, nativeSubject, nativeViewId,
                    backAction = AppScreenObservation.backReturned(nativeCanGoBack))
                // native-observation-end:back-suffix
            }
            bar.addView(backButton)
            bar.addView(barButton("↻", "再読み込み") { entry?.webView?.reload() })
            bar.addView(barButton("⋮", "メニュー") { screenMenu(it).show() })
            root.addView(bar, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(48)))
            root.addView(progress, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(2)))
            root.addView(container, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f))
        }

        ViewCompat.setOnApplyWindowInsetsListener(root) { view, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or
                    WindowInsetsCompat.Type.displayCutout() or
                    WindowInsetsCompat.Type.ime(),
            )
            view.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            WindowInsetsCompat.CONSUMED
        }
        return root
    }

    private fun barButton(glyph: String, label: String, color: Int = FOREGROUND, onClick: (View) -> Unit): TextView =
        TextView(this).apply {
            text = glyph
            contentDescription = label
            setTextColor(color)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 20f)
            gravity = Gravity.CENTER
            minWidth = dp(44)
            minHeight = dp(44)
            isClickable = true
            isFocusable = true
            val ripple = TypedValue()
            if (theme.resolveAttribute(android.R.attr.selectableItemBackgroundBorderless, ripple, true)) {
                setBackgroundResource(ripple.resourceId)
            }
            setOnClickListener(onClick)
        }

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private fun isWebHomeDark(config: Configuration = resources.configuration): Boolean =
        config.uiMode and Configuration.UI_MODE_NIGHT_MASK == Configuration.UI_MODE_NIGHT_YES

    private fun updateWebHomePalette(config: Configuration) {
        val root = webHomeRoot ?: return
        val menu = webHomeMenu ?: return
        val dark = isWebHomeDark(config)
        root.setBackgroundColor(if (dark) BAR_COLOR else Color.WHITE)
        container.setBackgroundColor(if (dark) BAR_COLOR else Color.WHITE)
        val foreground = if (dark) WEB_HOME_FOREGROUND_DARK else WEB_HOME_FOREGROUND_LIGHT
        val surface = if (dark) WEB_HOME_CONTROLS_DARK else WEB_HOME_CONTROLS_LIGHT
        menu.setTextColor(foreground)
        val circle = GradientDrawable().apply {
            shape = GradientDrawable.OVAL
            setColor(surface)
        }
        val ripple = ColorStateList.valueOf((foreground and 0x00ffffff) or 0x26000000)
        menu.background = RippleDrawable(ripple, circle, null)
        window.statusBarColor = if (dark) BAR_COLOR else Color.WHITE
        window.navigationBarColor = if (dark) BAR_COLOR else Color.WHITE
        WindowCompat.getInsetsController(window, root).apply {
            isAppearanceLightStatusBars = !dark
            isAppearanceLightNavigationBars = !dark
        }
    }

    private companion object {
        const val STATE_URL = "com.takosumi.appscreen.state.URL"
        const val STATE_GENERATION = "com.takosumi.appscreen.state.GENERATION"
        const val STATE_FILE_PICKER = "com.takosumi.appscreen.state.FILE_PICKER"
        const val SHELL_SCHEME = "takosumi"
        const val PROMPT_COOLDOWN_MS = 5_000L
        const val BROWSER_VIEW_COOLDOWN_MS = 3_000L
        const val DOWNLOAD_PROMPT_COOLDOWN_MS = 3_000L
        const val POPUP_TARGET_WINDOW_MS = 3_000L
        const val MENU_SHARE = 1
        const val MENU_BROWSER = 2
        const val MENU_PIN = 3
        const val MENU_SWITCH = 4
        const val MENU_CLOSE = 5
        const val MENU_BROWSER_VIEW = 6
        const val MENU_CLIENT = 7
        const val MENU_CHOOSE = 8
        const val MENU_RELOAD = 9
        const val MENU_SITE = 10
        const val MENU_HOME = 11
        val BAR_COLOR = Color.parseColor("#151517")
        val FOREGROUND = Color.parseColor("#F5F5F6")
        val WEB_HOME_CONTROLS_LIGHT = Color.parseColor("#F7F7F8")
        val WEB_HOME_CONTROLS_DARK = Color.parseColor("#202124")
        val WEB_HOME_FOREGROUND_LIGHT = Color.parseColor("#555B65")
        val WEB_HOME_FOREGROUND_DARK = Color.parseColor("#D5D7DD")
    }
}

/** Main-frame URLs a screen may show once committed. */
internal fun isAllowedCommittedUrl(url: String, origins: ScreenOrigins?): Boolean =
    AppScreenPolicy.isInScreen(url, origins) || url == "about:blank" || url == "about:srcdoc"

internal fun blockedResponse(): WebResourceResponse =
    WebResourceResponse(
        "text/plain",
        "utf-8",
        403,
        "Forbidden",
        emptyMap(),
        ByteArrayInputStream(ByteArray(0)),
    )

/** Refuse a main-frame request that is not https or not a page the screen shows. */
internal fun refusedMainFrame(request: WebResourceRequest, origins: ScreenOrigins?): Boolean {
    if (!request.isForMainFrame) return false
    if (request.url.scheme?.lowercase() != "https") return true
    return origins != null &&
        AppScreenPolicy.decide(request.url.toString(), mainFrame = true, origins).kind != NavigationKind.IN_APP
}

/** Client for a webview no activity shows: keeps the policy, asks nothing. */
internal class DetachedScreenClient(private val entry: AppScreenRegistry.Entry) : WebViewClient() {
    override fun onPageStarted(view: WebView, url: String?, favicon: android.graphics.Bitmap?) {
        if (entry.isWebHomeRoot(url)) entry.failedHomeDocument = false
        entry.resumeState.started(url)
    }

    override fun onPageCommitVisible(view: WebView, url: String?) {
        if (url == view.url) entry.resumeState.committed(url)
    }

    override fun onPageFinished(view: WebView, url: String?) {
        if (url == view.url) entry.resumeState.finished(url)
    }

    override fun onReceivedError(view: WebView, request: WebResourceRequest, error: WebResourceError) {
        if (request.isForMainFrame) {
            if (entry.isWebHomeRoot(request.url.toString())) entry.failedHomeDocument = true
            entry.resumeState.failed(request.url.toString())
        }
    }

    override fun onReceivedHttpError(view: WebView, request: WebResourceRequest, errorResponse: WebResourceResponse) {
        if (request.isForMainFrame && entry.isWebHomeRoot(request.url.toString()) && errorResponse.statusCode >= 400) {
            entry.failedHomeDocument = true
        }
    }

    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
        AppScreenPolicy.decide(request.url.toString(), request.isForMainFrame, entry.origins).kind !=
            NavigationKind.IN_APP

    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
        if (refusedMainFrame(request, entry.origins)) blockedResponse() else null

    override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
        if (entry.isWebHomeRoot(error.url)) entry.failedHomeDocument = true
        entry.resumeState.failed(error.url)
        handler.cancel()
    }

    // All webviews share one renderer; when it dies every client hears about
    // it. Returning false here would abort the whole app.
    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        AppScreenRegistry.handleCrashedWebView(view)
        return true
    }
}

/**
 * A popup's webview between `window.open` and its activity binding. An in-app
 * first page loads normally; another origin goes to the browser view, other
 * schemes are offered on the opener, and the empty popup is dropped.
 */
internal class PopupPrebindClient(private val popup: AppScreenRegistry.Entry) : WebViewClient() {
    override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean {
        val url = request.url.toString()
        val decision = AppScreenPolicy.decide(url, request.isForMainFrame, popup.origins)
        if (request.isForMainFrame) popup.popupTargetDecided = true
        if (decision.kind == NavigationKind.IN_APP) return false
        if (request.isForMainFrame) {
            val opener = AppScreenRegistry.openerHost(popup.key)
            when (decision.kind) {
                NavigationKind.EXTERNAL_CONFIRM -> opener?.confirmExternal(
                    url,
                    insecureHttp = decision.insecureHttp,
                    userGesture = request.hasGesture(),
                )
                NavigationKind.BROWSER_VIEW -> opener?.handOffToBrowserView(url, request.hasGesture())
                else -> Unit
            }
            val target = WeakReference(view)
            view.post {
                val popup = target.get()?.let { AppScreenRegistry.findByWebView(it) } ?: return@post
                // The popup's activity may have bound it meanwhile; let it finish.
                popup.host?.releaseEvictedWebView(popup)
                AppScreenRegistry.remove(popup.key)
            }
        }
        return true
    }

    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
        if (refusedMainFrame(request, popup.origins)) blockedResponse() else null

    override fun onReceivedSslError(view: WebView, handler: SslErrorHandler, error: SslError) {
        handler.cancel()
    }

    override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
        AppScreenRegistry.handleCrashedWebView(view)
        return true
    }
}
