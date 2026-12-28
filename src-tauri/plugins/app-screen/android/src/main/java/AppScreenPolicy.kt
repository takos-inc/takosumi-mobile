package com.takosumi.appscreen

import android.content.Intent
import android.net.Uri
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.CodingErrorAction

/**
 * Mirror of `src/url-policy.ts`. The shared table is
 * `navigation-policy-cases.json`; keep the three implementations equal.
 * BROWSER_VIEW: an https page the screen does not show (another site such as
 * an external sign-in, or a Takosumi page outside sign-in: the dashboard,
 * account pages, `/api/v1`) goes to the browser view instead of this WebView.
 * `AppScreenPolicyTest` runs this file against the shared table (Robolectric).
 */
internal enum class NavigationKind { IN_APP, BROWSER_VIEW, EXTERNAL_CONFIRM, BLOCK }

internal data class NavigationDecision(
    val kind: NavigationKind,
    val scheme: String,
    val insecureHttp: Boolean = false,
)

internal object AppScreenPolicy {
    private const val SHELL_SCHEME = "takosumi"
    private val validSchemeRegex = Regex("^[a-z][a-z0-9+.-]*$")
    private val dataSchemeRegex = Regex("^([a-zA-Z][a-zA-Z0-9+.-]*):")
    private val inScreenAbout = setOf("about:blank", "about:srcdoc")
    private val localContentSchemes = setOf(
        "about", "blob", "chrome", "chrome-extension", "content", "data", "file",
        "filesystem", "javascript", "view-source", "ws", "wss",
    )
    private val subframeWebSchemes = setOf("about", "blob", "data", "http", "https", "javascript")

    fun isValidScheme(scheme: String?): Boolean =
        scheme != null && validSchemeRegex.matches(scheme.lowercase())

    fun isBlockedScheme(scheme: String?): Boolean {
        val lower = scheme?.lowercase() ?: return true
        return lower == SHELL_SCHEME || lower in localContentSchemes
    }

    fun decide(
        rawUrl: String,
        mainFrame: Boolean,
        origins: ScreenOrigins? = null,
    ): NavigationDecision {
        val trimmed = rawUrl.trim()
        val uri = try {
            Uri.parse(trimmed)
        } catch (_: Exception) {
            return block("")
        }
        val scheme = uri.scheme?.lowercase() ?: return block("")
        if (!isValidScheme(scheme)) return block("")

        val web = scheme == "http" || scheme == "https"
        // The shell's own hosts, in every frame and both web schemes.
        if (web && AppScreenRules.isShellHost(uri.host)) return block(scheme)

        if (!mainFrame) {
            if (scheme !in subframeWebSchemes) return block(scheme)
            if (web) {
                if (!uri.userInfo.isNullOrEmpty() || AppScreenRules.hasRawUserInfo(trimmed)) {
                    return block(scheme)
                }
                if (origins != null) {
                    val origin = AppScreenRules.originOf(trimmed) ?: return block(scheme)
                    if (AppScreenRules.isTakosumiPageOutsideSignIn(origin, uri.encodedPath, origins)) {
                        return block(scheme)
                    }
                }
            }
            return inApp(scheme)
        }
        if (scheme == "https") {
            if (!uri.userInfo.isNullOrEmpty() || AppScreenRules.hasRawUserInfo(trimmed)) return block(scheme)
            if (uri.host.isNullOrEmpty()) return block(scheme)
            if (origins != null) {
                val kind = AppScreenRules.mainFrameDecision(AppScreenRules.originOf(trimmed), uri.encodedPath, origins)
                if (kind != NavigationKind.IN_APP) return NavigationDecision(kind, scheme)
            }
            return inApp(scheme)
        }
        if (scheme == "about" && trimmed.lowercase() in inScreenAbout) return inApp(scheme)
        if (isBlockedScheme(scheme)) return block(scheme)
        if (scheme == "intent") {
            // An intent: URI opens the scheme named in its fragment; judge that.
            val parsed = parseIntentTarget(trimmed)
            val target = parsed.scheme
            if (!parsed.valid || target == null || isBlockedScheme(target) || target == "intent") {
                return block(scheme)
            }
        }
        if (scheme == "http") {
            if (!uri.userInfo.isNullOrEmpty() || AppScreenRules.hasRawUserInfo(trimmed)) return block(scheme)
            return NavigationDecision(NavigationKind.EXTERNAL_CONFIRM, scheme, insecureHttp = true)
        }
        return NavigationDecision(NavigationKind.EXTERNAL_CONFIRM, scheme)
    }

    private data class ParsedIntentTarget(val valid: Boolean, val scheme: String? = null)

    private fun parseIntentTarget(rawUrl: String): ParsedIntentTarget {
        val trimmed = rawUrl.trim()
        // Like Intent.parseUri: the parameters follow the last '#'.
        val hash = trimmed.lastIndexOf('#')
        if (hash < 0 || !trimmed.startsWith("Intent;", hash + 1)) {
            return ParsedIntentTarget(valid = false)
        }
        var sawEnd = false
        var inSelector = false
        var namedScheme: String? = null
        var schemeCount = 0
        var ambiguousSchemeKey = false
        var invalidSchemeValue = false
        for (part in trimmed.substring(hash + "#Intent;".length).split(';')) {
            if (part.startsWith("end")) {
                sawEnd = true
                break
            }
            if (part == "SEL") {
                inSelector = true
                continue
            }
            if (inSelector) continue
            if (part.startsWith("scheme=")) {
                schemeCount += 1
                val decoded = percentDecodeStrict(part.substring("scheme=".length))
                val lower = decoded?.lowercase()
                if (lower == null || !validSchemeRegex.matches(lower)) {
                    invalidSchemeValue = true
                } else {
                    namedScheme = lower
                }
            } else if (part.startsWith("scheme=", ignoreCase = true)) {
                ambiguousSchemeKey = true
            }
        }
        if (!sawEnd) return ParsedIntentTarget(valid = false)
        if (schemeCount > 0) {
            return ParsedIntentTarget(
                valid = !invalidSchemeValue && !ambiguousSchemeKey && schemeCount == 1,
                scheme = if (invalidSchemeValue) null else namedScheme,
            )
        }
        // Without scheme=, `intent:x://...` opens the data part's own scheme.
        val colon = trimmed.indexOf(':')
        if (colon < 0 || colon >= hash) return ParsedIntentTarget(valid = false)
        val data = trimmed.substring(colon + 1, hash)
        val scheme = dataSchemeRegex.find(data)?.groupValues?.get(1)?.lowercase()
        return ParsedIntentTarget(
            valid = !ambiguousSchemeKey && scheme != null,
            scheme = scheme,
        )
    }

    /** The `scheme=` of `intent://...#Intent;scheme=x;end`, lowercased. */
    fun intentTargetScheme(rawUrl: String): String? = parseIntentTarget(rawUrl).scheme

    /**
     * Authoritatively re-checks an already-parsed external [Intent] before
     * `startActivity`. Rejects missing, invalid, blocked (`takosumi:` or
     * `localContentSchemes`), recursive `intent:`, shell-host, or own-package
     * targets, and strips explicit components, selectors, clipData, and flags.
     */
    fun validateExternalIntent(intent: Intent, ownPackageName: String): Intent? {
        val dataScheme = intent.data?.scheme?.lowercase()
        val intentScheme = intent.scheme?.lowercase()
        val effectiveScheme = dataScheme ?: intentScheme ?: return null
        if (!isValidScheme(effectiveScheme) || isBlockedScheme(effectiveScheme) || effectiveScheme == "intent") {
            return null
        }
        if (intentScheme != null && (intentScheme != effectiveScheme || isBlockedScheme(intentScheme))) {
            return null
        }
        if ((effectiveScheme == "http" || effectiveScheme == "https") &&
            AppScreenRules.isShellHost(intent.data?.host)
        ) {
            return null
        }
        if (intent.`package`?.equals(ownPackageName, ignoreCase = true) == true) {
            return null
        }
        // As browsers do: only browsable activities, no explicit target, no
        // URI permission grants carried over from the page.
        intent.addCategory(Intent.CATEGORY_BROWSABLE)
        intent.component = null
        intent.selector = null
        intent.clipData = null
        intent.flags = Intent.FLAG_ACTIVITY_NEW_TASK
        return intent
    }

    /** Parses and validates an external URL or `intent:` URI for `openExternally`. */
    fun parseExternalIntent(rawUrl: String, ownPackageName: String): Intent? {
        val trimmed = rawUrl.trim()
        if (decide(trimmed, mainFrame = true).kind == NavigationKind.BLOCK) return null
        val intent = if (trimmed.startsWith("intent:", ignoreCase = true)) {
            try {
                Intent.parseUri(trimmed, Intent.URI_INTENT_SCHEME)
            } catch (_: Exception) {
                null
            }
        } else {
            try {
                Intent(Intent.ACTION_VIEW, Uri.parse(trimmed))
            } catch (_: Exception) {
                null
            }
        } ?: return null
        return validateExternalIntent(intent, ownPackageName)
    }

    private fun percentDecodeStrict(raw: String): String? {
        if (!raw.contains('%')) return raw
        val input = raw.toByteArray(Charsets.UTF_8)
        val out = ByteArray(input.size)
        var outLen = 0
        var index = 0
        while (index < input.size) {
            val byte = input[index]
            if (byte == '%'.code.toByte()) {
                if (index + 2 >= input.size) return null
                val hi = hexValue(input[index + 1])
                val lo = hexValue(input[index + 2])
                if (hi < 0 || lo < 0) return null
                out[outLen++] = ((hi shl 4) or lo).toByte()
                index += 3
            } else {
                out[outLen++] = byte
                index += 1
            }
        }
        return try {
            Charsets.UTF_8.newDecoder()
                .onMalformedInput(CodingErrorAction.REPORT)
                .onUnmappableCharacter(CodingErrorAction.REPORT)
                .decode(ByteBuffer.wrap(out, 0, outLen))
                .toString()
        } catch (_: CharacterCodingException) {
            null
        }
    }

    private fun hexValue(byte: Byte): Int = when (val c = byte.toInt() and 0xFF) {
        in '0'.code..'9'.code -> c - '0'.code
        in 'a'.code..'f'.code -> c - 'a'.code + 10
        in 'A'.code..'F'.code -> c - 'A'.code + 10
        else -> -1
    }

    /** True when a screen with [origins] shows [rawUrl] itself. */
    fun isInScreen(rawUrl: String, origins: ScreenOrigins?): Boolean =
        isLaunchable(rawUrl) && decide(rawUrl, mainFrame = true, origins).kind == NavigationKind.IN_APP

    /** https with a host and no user info: the only URLs a screen opens with. */
    fun isLaunchable(rawUrl: String): Boolean {
        val uri = try {
            Uri.parse(rawUrl.trim())
        } catch (_: Exception) {
            return false
        }
        return uri.scheme?.lowercase() == "https" &&
            decide(rawUrl, mainFrame = true).kind == NavigationKind.IN_APP
    }

    /** ASCII host (with port) for the top bar; empty when there is none. */
    fun displayHost(rawUrl: String?): String {
        if (rawUrl.isNullOrBlank()) return ""
        val uri = try {
            Uri.parse(rawUrl)
        } catch (_: Exception) {
            return ""
        }
        val host = uri.host ?: return if (rawUrl.startsWith("about:")) rawUrl else ""
        return if (uri.port > 0) "$host:${uri.port}" else host
    }

    fun origin(rawUrl: String): String? {
        val uri = try {
            Uri.parse(rawUrl)
        } catch (_: Exception) {
            return null
        }
        val scheme = uri.scheme?.lowercase() ?: return null
        val host = uri.host?.lowercase() ?: return null
        return if (uri.port > 0) "$scheme://$host:${uri.port}" else "$scheme://$host"
    }

    private fun inApp(scheme: String) = NavigationDecision(NavigationKind.IN_APP, scheme)

    private fun block(scheme: String) = NavigationDecision(NavigationKind.BLOCK, scheme)
}
