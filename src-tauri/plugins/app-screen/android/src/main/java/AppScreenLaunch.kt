package com.takosumi.appscreen

import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.net.Uri
import android.util.Base64
import androidx.core.content.pm.ShortcutInfoCompat
import androidx.core.content.pm.ShortcutManagerCompat
import androidx.core.graphics.drawable.IconCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.nio.charset.StandardCharsets
import java.security.MessageDigest

/**
 * The declared native app the bar offers ("{name}で開く"). A verified one has
 * its links; an unverified one has none and sends the person to the chooser.
 */
internal data class BannerClient(
    val name: String,
    val verified: Boolean,
    val packageName: String? = null,
    val appLink: String? = null,
    val open: String? = null,
) {
    fun toJson(): JSONObject = JSONObject()
        .put("name", name)
        .put("verified", verified)
        .apply {
            packageName?.let { put("package", it) }
            appLink?.let { put("appLink", it) }
            open?.let { put("open", it) }
        }

    companion object {
        /** Re-checks everything; an invalid client is dropped, not repaired. */
        fun of(
            name: String?,
            verified: Boolean,
            packageName: String?,
            appLink: String?,
            open: String?,
        ): BannerClient? {
            if (!AppScreenRules.isClientName(name)) return null
            if (!verified) {
                return if (packageName == null && appLink == null && open == null) {
                    BannerClient(name!!.trim(), verified = false)
                } else {
                    null
                }
            }
            if (!AppScreenRules.isAndroidPackage(packageName)) return null
            if (appLink != null && !AppScreenRules.isHttpsLink(appLink)) return null
            if (open != null && !AppScreenRules.isCustomSchemeLink(open)) return null
            if (appLink == null && open == null) return null
            return BannerClient(name!!.trim(), verified = true, packageName, appLink, open)
        }

        fun fromJson(raw: String?): BannerClient? = try {
            raw?.let { JSONObject(it) }?.let { json ->
                of(
                    json.optString("name").ifEmpty { null },
                    json.optBoolean("verified", false),
                    json.optString("package").ifEmpty { null },
                    json.optString("appLink").ifEmpty { null },
                    json.optString("open").ifEmpty { null },
                )
            }
        } catch (_: Exception) {
            null
        }
    }
}

/** One app screen to show: identity, first URL and the name for its task. */
internal data class ScreenRequest(
    val key: String,
    val url: String,
    val title: String,
    val popup: Boolean = false,
    val webHome: Boolean = false,
    val profile: String = AppScreenProfiles.SHARED,
    /**
     * The Takosumi origins (the instance's Accounts and the instance itself):
     * the screen shows only their sign-in pages.
     */
    val accountsOrigins: Set<String> = emptySet(),
    /** (instance, account) the last page is remembered for. */
    val scope: String? = null,
    /** Reopen at the last remembered page instead of [url]. */
    val resume: Boolean = false,
    val client: BannerClient? = null,
) {
    val appOrigin: String? get() = AppScreenRules.originOf(url)

    fun webHomeRootUrl(): String? =
        if (webHome) AppScreenRules.originOf(url)?.let { "$it/" } else null

    fun hasConsistentProfile(): Boolean =
        if (webHome) (isWebHomeUrl(url) || (!resume && isWebHomeInstallUrl(url))) && key == webHomeKey(url, profile)
        else if (profile == AppScreenProfiles.SHARED) !key.startsWith("web-home:") && !key.startsWith("app-home:")
        else isIsolatedAppHome(key, profile, scope)

    /** What this screen shows; everything else goes to the browser view. */
    val origins: ScreenOrigins?
        get() = if (webHome) null else ScreenOrigins(appOrigin, accountsOrigins)

    /**
     * What is kept beyond this launch (task restore, shortcuts): the declared
     * app only as a label, never its links, so an app the operator stops
     * trusting is not opened from a stale copy; the bar then asks the shell,
     * which reads the current declaration. For Web homes, always persist the
     * site root `/` rather than a one-shot `/install` handoff URL.
     */
    fun persisted(): ScreenRequest = copy(
        url = webHomeRootUrl() ?: url,
        client = client?.let { BannerClient(it.name, verified = false) },
    )

    fun toJson(): JSONObject = persisted().let { kept ->
        JSONObject()
            .put("url", kept.url)
            .put("title", kept.title)
            .put("webHome", kept.webHome)
            .put("profile", kept.profile)
            .apply {
                if (kept.accountsOrigins.isNotEmpty()) put("accountsOrigins", JSONArray(kept.accountsOrigins.toList()))
                kept.scope?.let { put("scope", it) }
                kept.client?.let { put("client", it.toJson().toString()) }
            }
    }

    companion object {
        private val digestPattern = Regex("[0-9a-f]{64}")

        fun isIsolatedAppHome(key: String, profile: String, scope: String?): Boolean {
            return scope != null && digestPattern.matches(scope) && isIsolatedAppHomeKey(key, profile)
        }

        fun isIsolatedAppHomeKey(key: String, profile: String): Boolean {
            if (profile == AppScreenProfiles.SHARED || !AppScreenProfiles.isValid(profile)) return false
            val prefix = "app-home:$profile:"
            return key.startsWith(prefix) && digestPattern.matches(key.removePrefix(prefix))
        }

        fun webHomeKey(url: String, profile: String): String =
            if (profile == AppScreenProfiles.SHARED) "web-home:${AppScreenRules.originOf(url)}"
            else "web-home:$profile:${AppScreenRules.originOf(url)}"

        fun isWebHomeUrl(raw: String): Boolean =
            AppScreenPolicy.isLaunchable(raw) &&
                raw == "${AppScreenRules.originOf(raw)}/"

        fun isWebHomeInstallUrl(raw: String): Boolean =
            AppScreenPolicy.isLaunchable(raw) && AppScreenRules.isWebHomeInstallUrl(raw)

        const val SCOPE_MAX_LENGTH = 512

        const val ACCOUNTS_ORIGINS_MAX = 32

        /** Null when any is not an https origin or there are too many. */
        fun checkedAccountsOrigins(raw: List<String>?): Set<String>? {
            if (raw == null) return emptySet()
            if (raw.size > ACCOUNTS_ORIGINS_MAX || raw.any { !AppScreenRules.isHttpsOrigin(it) }) return null
            return raw.toSet()
        }

        fun checkedScope(raw: String?): String? =
            raw?.takeIf { it.isNotEmpty() && it.length <= SCOPE_MAX_LENGTH && it.none { c -> c.isISOControl() } }

        fun checkedProfile(raw: String?, webHome: Boolean, key: String = "", scope: String? = null): String? {
            val profile = raw ?: AppScreenProfiles.SHARED
            return profile.takeIf {
                AppScreenProfiles.isValid(it) &&
                    (webHome || it == AppScreenProfiles.SHARED || isIsolatedAppHome(key, it, scope))
            }
        }

        /** A request stored by [toJson] (task restore, shortcuts). */
        fun fromJson(key: String, json: JSONObject): ScreenRequest = ScreenRequest(
            key = key,
            url = json.optString("url"),
            webHome = json.optBoolean("webHome", false),
            profile = requireNotNull(checkedProfile(
                if (json.has("profile")) json.getString("profile") else null,
                json.optBoolean("webHome", false),
                key,
                checkedScope(json.optString("scope").ifEmpty { null }),
            )),
            title = json.optString("title"),
            accountsOrigins = checkedAccountsOrigins(
                json.optJSONArray("accountsOrigins")?.let { array -> List(array.length()) { array.optString(it) } },
            ) ?: emptySet(),
            scope = checkedScope(json.optString("scope").ifEmpty { null }),
            resume = true,
            client = BannerClient.fromJson(json.optString("client").ifEmpty { null }),
        ).also { require(it.hasConsistentProfile()) { "The restored profile does not match its screen identity." } }
    }
}

internal object AppScreenLaunch {
    const val EXTRA_KEY = "com.takosumi.appscreen.KEY"
    const val EXTRA_URL = "com.takosumi.appscreen.URL"
    const val EXTRA_TITLE = "com.takosumi.appscreen.TITLE"
    const val EXTRA_PROFILE = "com.takosumi.appscreen.PROFILE"
    const val EXTRA_WEB_HOME = "com.takosumi.appscreen.WEB_HOME"
    const val EXTRA_POPUP = "com.takosumi.appscreen.POPUP"
    const val EXTRA_ACCOUNTS_ORIGINS = "com.takosumi.appscreen.ACCOUNTS_ORIGINS"
    const val EXTRA_SCOPE = "com.takosumi.appscreen.SCOPE"
    const val EXTRA_RESUME = "com.takosumi.appscreen.RESUME"
    const val EXTRA_CLIENT = "com.takosumi.appscreen.CLIENT"
    private const val SCHEME = "takosumi"
    private const val HOST = "app"
    private const val KEY_MAX_LENGTH = 512
    private const val LAUNCH_PREFERENCES = "com.takosumi.appscreen.launch.v1"
    private const val MAX_REMEMBERED = 64
    private const val TITLE_MAX_LENGTH = 128
    private val isolatedApps = AppScreenLaunchAuthority<ScreenRequest>(android.os.SystemClock::elapsedRealtime)
    private val failedIsolatedAppRetirements = mutableSetOf<String>()

    /** A shell command may launch one isolated app in this process only. */
    fun allowInProcessLaunch(request: ScreenRequest): Boolean {
        if (request.webHome || request.profile == AppScreenProfiles.SHARED) return true
        val scope = request.scope ?: return false
        if (!ScreenRequest.isIsolatedAppHome(request.key, request.profile, scope) ||
            AppScreenRegistry.hasConflictingIsolatedApp(request.profile, scope)
        ) return false
        return isolatedApps.allow(request.profile, scope, request.key, request)
    }

    fun cancelInProcessLaunch(request: ScreenRequest) = isolatedApps.cancel(request.key, request)

    fun isRetiredIsolatedAppProfile(profile: String): Boolean = isolatedApps.isRetired(profile)

    /** Retire this scope's profile (or every profile owned by this scope when profile is null). */
    fun retireIsolatedAppProfile(profile: String?, scope: String): Boolean {
        if (!Regex("[0-9a-f]{64}").matches(scope)) return false
        if (profile == null) {
            val targets = isolatedApps.profilesForScope(scope) + AppScreenRegistry.isolatedProfilesForScope(scope)
            var ok = true
            for (target in targets) {
                if (!retireIsolatedAppProfile(target, scope)) ok = false
            }
            return ok
        }
        if (!AppScreenProfiles.isValid(profile) || profile == AppScreenProfiles.SHARED ||
            profile in failedIsolatedAppRetirements ||
            AppScreenRegistry.hasConflictingIsolatedApp(profile, scope)
        ) return false
        if (!isolatedApps.retire(profile, scope, AppScreenRegistry.hasProfile(profile))) return false
        try {
            AppScreenRegistry.retireIsolatedApps(profile, scope)
        } catch (_: Exception) {
            // A view may have detached from the registry before its teardown failed.
            failedIsolatedAppRetirements.add(profile)
            return false
        }
        var ok = !AppScreenRegistry.hasProfile(profile)
        // Also retire any earlier process-local profiles owned by the same scope (e.g. before a JS reload).
        val siblings = (isolatedApps.profilesForScope(scope) + AppScreenRegistry.isolatedProfilesForScope(scope))
            .filter { it != profile && (!isolatedApps.isRetired(it) || AppScreenRegistry.hasProfile(it)) }
        for (sibling in siblings) {
            if (!retireIsolatedAppProfile(sibling, scope)) ok = false
        }
        return ok
    }

    private fun isAuthorizedIsolatedApp(request: ScreenRequest): Boolean {
        if (request.webHome || request.profile == AppScreenProfiles.SHARED) return true
        if (!ScreenRequest.isIsolatedAppHome(request.key, request.profile, request.scope)) return false
        val liveMatches = AppScreenRegistry.get(request.key)?.let {
            it.profile == request.profile && it.scope == request.scope && !it.popup
        }
        return isolatedApps.authorize(request.profile, requireNotNull(request.scope), request.key, request, liveMatches)
    }

    /** Identify a closed app-home document solely for the reopen-from-home message. */
    fun isIsolatedAppHomeDocument(intent: Intent?): Boolean {
        if (intent == null || intent.getBooleanExtra(EXTRA_POPUP, false) ||
            intent.getBooleanExtra(EXTRA_WEB_HOME, false)
        ) return false
        val key = intent.getStringExtra(EXTRA_KEY)
            ?: intent.data?.takeIf { it.scheme == SCHEME && it.host == HOST }?.getQueryParameter("key")
            ?: return false
        return ScreenRequest.isIsolatedAppHomeKey(key, key.substringAfter(':').substringBefore(':'))
    }

    /**
     * The intent for an app's own task. Its data, `takosumi://app?key=...`,
     * names the document, so the same app returns to its existing task.
     */
    fun documentIntent(context: Context, request: ScreenRequest): Intent =
        Intent(context, AppScreenActivity::class.java).apply {
            action = Intent.ACTION_VIEW
            data = documentUri(request.key)
            putExtra(EXTRA_KEY, request.key)
            putExtra(EXTRA_URL, request.url)
            putExtra(EXTRA_TITLE, request.title)
            putExtra(EXTRA_RESUME, request.resume)
            putExtra(EXTRA_WEB_HOME, request.webHome)
            putExtra(EXTRA_PROFILE, request.profile)
            if (request.accountsOrigins.isNotEmpty()) {
                putExtra(EXTRA_ACCOUNTS_ORIGINS, request.accountsOrigins.toTypedArray())
            }
            request.scope?.let { putExtra(EXTRA_SCOPE, it) }
            request.client?.let { putExtra(EXTRA_CLIENT, it.toJson().toString()) }
            addFlags(Intent.FLAG_ACTIVITY_NEW_DOCUMENT)
        }

    /** A `window.open` / `target=_blank` screen, stacked on its opener. */
    fun popupIntent(context: Context, key: String, title: String): Intent =
        Intent(context, AppScreenActivity::class.java).apply {
            action = Intent.ACTION_VIEW
            data = documentUri(key)
            putExtra(EXTRA_KEY, key)
            putExtra(EXTRA_URL, "about:blank")
            putExtra(EXTRA_TITLE, title)
            putExtra(EXTRA_POPUP, true)
        }

    fun documentUri(key: String): Uri =
        Uri.Builder().scheme(SCHEME).authority(HOST).appendQueryParameter("key", key).build()

    /**
     * Reads a screen intent. Accepts the extras written above; a document
     * restored without extras (Recents after a reboot) uses the launch stored
     * for its key; a `takosumi://app?url=` link may carry the URL alone
     * (keyed by its origin).
     */
    fun parse(context: Context, intent: Intent?): ScreenRequest? {
        if (intent == null) return null
        val popup = intent.getBooleanExtra(EXTRA_POPUP, false)
        val data = intent.data?.takeIf { it.scheme == SCHEME && it.host == HOST }
        val dataKey = data?.getQueryParameter("key")
        val stored = if (!popup && intent.getStringExtra(EXTRA_URL) == null && dataKey != null) {
            recall(context, dataKey)
        } else {
            null
        }
        val url = intent.getStringExtra(EXTRA_URL)
            ?: stored?.url
            ?: data?.getQueryParameter("url")
            ?: return null
        if (!popup && !AppScreenPolicy.isLaunchable(url)) return null
        val key = intent.getStringExtra(EXTRA_KEY)
            ?: dataKey
            ?: AppScreenPolicy.origin(url)?.let { "origin:$it" }
            ?: return null
        if (key.isBlank() || key.length > KEY_MAX_LENGTH) return null
        val title = (intent.getStringExtra(EXTRA_TITLE) ?: stored?.title ?: AppScreenPolicy.displayHost(url))
            .take(TITLE_MAX_LENGTH)
        if (popup) return ScreenRequest(key, url, title, popup = true,
            profile = AppScreenRegistry.get(key)?.profile ?: return null)
        val webHome = intent.getBooleanExtra(EXTRA_WEB_HOME, false)
        val rawScope = intent.getStringExtra(EXTRA_SCOPE)
        val profile = ScreenRequest.checkedProfile(intent.getStringExtra(EXTRA_PROFILE), webHome, key, rawScope) ?: return null
        if (stored != null) return stored.copy(key = key, title = title)
            .takeIf { it.hasConsistentProfile() && isAuthorizedIsolatedApp(it) }
        return ScreenRequest(
            key = key,
            url = url,
            title = title,
            accountsOrigins = ScreenRequest.checkedAccountsOrigins(
                intent.getStringArrayExtra(EXTRA_ACCOUNTS_ORIGINS)?.toList(),
            ) ?: emptySet(),
            scope = ScreenRequest.checkedScope(rawScope),
            // A bare `takosumi://app?url=` names a page; it never resumes elsewhere.
            resume = intent.getBooleanExtra(EXTRA_RESUME, false),
            webHome = webHome,
            profile = profile,
            client = BannerClient.fromJson(intent.getStringExtra(EXTRA_CLIENT)),
        ).takeIf { it.hasConsistentProfile() && isAuthorizedIsolatedApp(it) }
    }

    /** Forget only the launch belonging to the explicitly cleared Web home. */
    fun clearWebHome(context: Context, profile: String, key: String): Boolean {
        val preferences = context.getSharedPreferences(LAUNCH_PREFERENCES, Context.MODE_PRIVATE)
        val editor = preferences.edit().remove(digest(key))
        for ((storedId, value) in preferences.all) {
            val data = (value as? String)?.let { runCatching { JSONObject(it) }.getOrNull() }
            if (data?.optString("profile") == profile && data.optBoolean("webHome")) editor.remove(storedId)
        }
        return editor.commit()
    }

    /** Keep the screen's launch so its task can be restored without extras. */
    fun remember(context: Context, request: ScreenRequest) {
        if (request.popup || !AppScreenPolicy.isLaunchable(request.url) ||
            (!request.webHome && request.profile != AppScreenProfiles.SHARED)
        ) return
        try {
            val preferences = context.getSharedPreferences(LAUNCH_PREFERENCES, Context.MODE_PRIVATE)
            val editor = preferences.edit().putString(
                digest(request.key),
                request.toJson().put("t", System.currentTimeMillis()).toString(),
            )
            val all = preferences.all
            if (all.size > MAX_REMEMBERED) {
                all.mapNotNull { (id, value) ->
                    (value as? String)?.let { runCatching { id to JSONObject(it).optLong("t") }.getOrNull() }
                }
                    .sortedBy { it.second }
                    .take(all.size - MAX_REMEMBERED)
                    .forEach { editor.remove(it.first) }
            }
            editor.apply()
        } catch (_: Exception) {
            // Restoring after a reboot is a convenience.
        }
    }

    private fun recall(context: Context, key: String): ScreenRequest? = try {
        context.getSharedPreferences(LAUNCH_PREFERENCES, Context.MODE_PRIVATE)
            .getString(digest(key), null)
            ?.let { JSONObject(it) }
            ?.let { ScreenRequest.fromJson(key, it) }
            ?.takeIf { AppScreenPolicy.isLaunchable(it.url) }
    } catch (_: Exception) {
        null
    }

    fun digest(key: String): String =
        MessageDigest.getInstance("SHA-256")
            .digest(key.toByteArray(StandardCharsets.UTF_8))
            .joinToString("") { byte -> "%02x".format(byte.toInt() and 0xff) }
}

/**
 * Icons drawn by the shell (PNG, already rasterized from SVG or a glyph),
 * stored per screen so tasks and shortcuts have them even when the shell is
 * not running.
 */
internal object AppScreenIcons {
    private const val DIRECTORY = "app-screen-icons"
    private const val MAX_PIXELS = 256

    fun store(context: Context, key: String, base64Png: String?) {
        if (base64Png.isNullOrEmpty()) return
        val bytes = try {
            Base64.decode(base64Png, Base64.DEFAULT)
        } catch (_: IllegalArgumentException) {
            return
        }
        // Decode and re-encode, so only a real bounded bitmap is kept.
        val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return
        val bitmap = scaled(decoded, MAX_PIXELS)
        val file = file(context, key)
        file.parentFile?.mkdirs()
        val temp = File(file.parentFile, "${file.name}.tmp")
        FileOutputStream(temp).use { out -> bitmap.compress(Bitmap.CompressFormat.PNG, 100, out) }
        if (!temp.renameTo(file)) temp.delete()
    }

    fun load(context: Context, key: String): Bitmap? {
        val file = file(context, key)
        return if (file.isFile) BitmapFactory.decodeFile(file.absolutePath) else null
    }

    fun delete(context: Context, key: String) {
        file(context, key).delete()
    }

    /** Launcher masks crop adaptive icons; keep the icon inside the safe zone. */
    fun adaptive(icon: Bitmap): Bitmap {
        val size = 216
        val inner = 144
        val output = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(output)
        canvas.drawColor(Color.WHITE)
        val offset = (size - inner) / 2
        canvas.drawBitmap(
            icon,
            null,
            Rect(offset, offset, offset + inner, offset + inner),
            Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG),
        )
        return output
    }

    private fun scaled(bitmap: Bitmap, max: Int): Bitmap {
        val largest = maxOf(bitmap.width, bitmap.height)
        if (largest <= max) return bitmap
        val ratio = max.toFloat() / largest
        return Bitmap.createScaledBitmap(
            bitmap,
            maxOf(1, (bitmap.width * ratio).toInt()),
            maxOf(1, (bitmap.height * ratio).toInt()),
            true,
        )
    }

    private fun file(context: Context, key: String) =
        File(File(context.filesDir, DIRECTORY), "${AppScreenLaunch.digest(key)}.png")
}

/**
 * Home-screen shortcuts: pinned ones the person adds from an app screen, and
 * dynamic ones (the long-press menu) for the most used apps.
 */
internal object AppScreenShortcuts {
    private const val PREFERENCES = "com.takosumi.appscreen.usage.v1"
    private const val MAX_TRACKED = 32

    fun isPinSupported(context: Context): Boolean =
        ShortcutManagerCompat.isRequestPinShortcutSupported(context)

    fun requestPin(context: Context, request: ScreenRequest): Boolean {
        if (!request.webHome && request.profile != AppScreenProfiles.SHARED) return false
        if (!isPinSupported(context)) return false
        return ShortcutManagerCompat.requestPinShortcut(context, info(context, request), null)
    }

    /** Count an open and keep the most used apps as dynamic shortcuts. */
    fun reportOpened(context: Context, request: ScreenRequest) {
        if (request.popup || (!request.webHome && request.profile != AppScreenProfiles.SHARED)) return
        try {
            val preferences = context.getSharedPreferences(PREFERENCES, Context.MODE_PRIVATE)
            val id = shortcutId(request.key)
            val previous = preferences.getString(id, null)?.let { runCatching { JSONObject(it) }.getOrNull() }
            val usage = request.toJson()
                .put("key", request.key)
                .put("count", (previous?.optInt("count") ?: 0) + 1)
                .put("lastUsed", System.currentTimeMillis())
            val editor = preferences.edit().putString(id, usage.toString())
            val all = preferences.all.mapNotNull { (storedId, value) ->
                if (storedId == id) null
                else (value as? String)?.let { runCatching { JSONObject(it) }.getOrNull() }
            } + usage
            all.sortedBy { it.optLong("lastUsed") }
                .take(maxOf(0, all.size - MAX_TRACKED))
                .forEach { stale -> editor.remove(shortcutId(stale.optString("key"))) }
            editor.apply()

            val limit = minOf(4, ShortcutManagerCompat.getMaxShortcutCountPerActivity(context))
            val top = all.sortedWith(
                compareByDescending<JSONObject> { it.optInt("count") }
                    .thenByDescending { it.optLong("lastUsed") },
            ).take(limit)
            val shortcuts = top.mapIndexedNotNull { rank, item ->
                val screen = ScreenRequest.fromJson(item.optString("key"), item)
                if (screen.key.isEmpty() || !AppScreenPolicy.isLaunchable(screen.url) ||
                    (!screen.webHome && screen.profile != AppScreenProfiles.SHARED)
                ) null
                else info(context, screen, rank)
            }
            ShortcutManagerCompat.setDynamicShortcuts(context, shortcuts)
            ShortcutManagerCompat.reportShortcutUsed(context, id)
        } catch (_: Exception) {
            // Shortcuts are a convenience; opening the screen must not fail.
        }
    }

    fun info(context: Context, request: ScreenRequest, rank: Int = 0): ShortcutInfoCompat {
        val icon = AppScreenIcons.load(context, request.key)
            ?.let { IconCompat.createWithAdaptiveBitmap(AppScreenIcons.adaptive(it)) }
            ?: IconCompat.createWithResource(context, context.applicationInfo.icon)
        val label = request.title.ifBlank { AppScreenPolicy.displayHost(request.url) }
        return ShortcutInfoCompat.Builder(context, shortcutId(request.key))
            .setShortLabel(label.take(25))
            .setLongLabel(label.take(64))
            .setIcon(icon)
            .setIntent(AppScreenLaunch.documentIntent(context, request.persisted()))
            .setRank(rank)
            .build()
    }

    private fun shortcutId(key: String) = "screen-" + AppScreenLaunch.digest(key).take(40)
}
