package com.takosumi.appscreen

import java.net.URLDecoder

/**
 * Rules without Android types, so `src/test` runs them on the JVM. They mirror
 * `src/url-policy.ts` and `src/app-clients.ts`; the shared fixtures are
 * `navigation-policy-cases.json` (origins) and `resume-url-cases.json`.
 *
 * URLs reaching these functions come from the WebView or the shell already
 * canonical (lowercase scheme and host, punycode, default port dropped), so
 * origins are read from the text rather than with a second URL parser.
 */
/**
 * What one app screen may show: its app's origin in full, and on the Takosumi
 * origins (the instance's Accounts and the instance itself) only
 * [AppScreenRules.ACCOUNTS_SIGN_IN_PATHS].
 */
internal data class ScreenOrigins(val appOrigin: String?, val accountsOrigins: Set<String>)

internal object AppScreenRules {
    /** Hosts the Tauri shell serves its own UI and IPC from (and any `*.localhost`). */
    val SHELL_HOSTS = setOf("tauri.localhost", "ipc.localhost", "asset.localhost")

    /**
     * The pages an app's Takosumi sign-in passes through on the Takosumi
     * origins, compared exactly on the percent-encoded path.
     */
    val ACCOUNTS_SIGN_IN_PATHS = setOf(
        "/oauth/authorize", "/oauth/upstream/authorize", "/oauth/upstream/callback",
        "/sign-in", "/sign-in/callback",
    )

    /** Takosumi's `hasCredentialQueryParams` names plus OAuth/SAML callback values. */
    val CREDENTIAL_QUERY_NAMES = setOf(
        "accesskey", "accesstoken", "apikey", "auth", "authorization", "bearertoken",
        "clientsecret", "cookie", "credential", "credentials", "credentialvalue", "jwt",
        "passwd", "password", "privatekey", "proxyauthorization", "refreshtoken", "secret",
        "session", "sessionid", "sessiontoken", "sig", "signature", "signingkey", "token",
        "xamzcredential", "xamzsecuritytoken", "xamzsignature", "xgoogcredential",
        "xgoogsignature", "xapikey", "code", "idtoken", "oauthtoken", "oauthverifier",
        "samlresponse", "ticket",
    )

    /** Mirror of takosumi `INTERFACE_CLIENT_BLOCKED_SCHEMES`. */
    val BLOCKED_CLIENT_SCHEMES = setOf(
        "http", "https", "javascript", "vbscript", "data", "file", "filesystem", "blob",
        "about", "content", "intent", "android-app", "takosumi", "tel", "callto", "sms",
        "smsto", "mms", "mmsto", "mailto", "facetime", "facetime-audio", "facetime-prompt",
        "facetime-audio-prompt", "itms", "itmss", "itms-apps", "itms-appss", "itms-services",
        "itms-beta", "market", "app-settings", "app-prefs", "prefs", "shortcuts",
        "x-web-search", "x-safari-http", "x-safari-https", "googlechrome", "googlechromes",
        "googlechrome-x-callback", "firefox", "firefox-focus", "focus", "microsoft-edge",
        "microsoft-edge-http", "microsoft-edge-https", "opera", "opera-http", "opera-https",
        "touch-http", "touch-https", "brave", "duckduckgo", "ddgquicklink", "samsunginternet",
        "yandexbrowser-open-url", "firefox-klar", "onionhttp", "onionhttps", "ws", "wss", "ftp",
    )

    const val RESUME_URL_MAX_LENGTH = 4_096
    private const val CLIENT_LINK_MAX_LENGTH = 2_048
    private const val CLIENT_IDENTIFIER_MAX_LENGTH = 155
    private const val OWN_APP_ID = "com.takosumi"
    private val AUTHORITY = Regex("^([A-Za-z][A-Za-z0-9+.-]*)://([^/?#\\\\]*)")
    private val CUSTOM_SCHEME = Regex("^[a-z][a-z0-9+.-]{1,31}$")
    private val PACKAGE_SEGMENT = Regex("^[A-Za-z][A-Za-z0-9_]*$")
    private val HEX_COLOR = Regex("^#[0-9A-Fa-f]{6}$")
    private val TRAILING_DOT = Regex("\\.+(?=(?::\\d+)?$)")

    /**
     * `scheme://host[:port]` as `URL.origin` writes it: lowercase, default
     * port dropped. Null without an authority or with user info.
     */
    fun originOf(rawUrl: String): String? {
        val match = AUTHORITY.find(rawUrl.trim()) ?: return null
        val scheme = match.groupValues[1].lowercase()
        val authority = match.groupValues[2]
        if (authority.isEmpty() || authority.contains('@')) return null
        val host: String
        val port: String?
        if (authority.startsWith("[")) {
            val end = authority.indexOf(']')
            if (end < 0) return null
            host = authority.substring(0, end + 1)
            val rest = authority.substring(end + 1)
            if (rest.isNotEmpty() && !rest.startsWith(":")) return null
            port = rest.removePrefix(":").ifEmpty { null }
        } else {
            val colon = authority.lastIndexOf(':')
            host = if (colon >= 0) authority.substring(0, colon) else authority
            port = if (colon >= 0) authority.substring(colon + 1).ifEmpty { null } else null
        }
        if (host.isEmpty() || (port != null && !port.all { it in '0'..'9' })) return null
        val defaultPort = when (scheme) {
            "https" -> 443
            "http" -> 80
            else -> -1
        }
        val number = port?.toIntOrNull()
        if (port != null && (number == null || number > 65_535)) return null
        val shownPort = if (number == null || number == defaultPort) "" else ":$number"
        return "$scheme://${host.lowercase()}$shownPort"
    }

    /** An `@` in the authority, even with empty user info (`https://:@host/`). */
    fun hasRawUserInfo(rawUrl: String): Boolean =
        AUTHORITY.find(rawUrl.trim())?.groupValues?.get(2)?.contains('@') == true

    fun isShellHost(host: String?): Boolean {
        val name = host?.lowercase()?.trimEnd('.') ?: return false
        return name in SHELL_HOSTS || name.endsWith(".localhost")
    }

    /**
     * An https main-frame page of a screen: IN_APP on the app's origin and on
     * the sign-in paths of the Takosumi origins, BROWSER_VIEW otherwise (the
     * dashboard, account pages, `/api/v1`, other sites).
     */
    fun mainFrameDecision(origin: String?, encodedPath: String?, origins: ScreenOrigins): NavigationKind {
        if (origin == null) return NavigationKind.BROWSER_VIEW
        if (isTakosumiOrigin(origin, origins)) {
            return if (encodedPath in ACCOUNTS_SIGN_IN_PATHS) NavigationKind.IN_APP else NavigationKind.BROWSER_VIEW
        }
        return if (origin == origins.appOrigin) NavigationKind.IN_APP else NavigationKind.BROWSER_VIEW
    }

    /** A subframe on a Takosumi origin outside sign-in is refused. */
    fun isTakosumiPageOutsideSignIn(origin: String?, encodedPath: String?, origins: ScreenOrigins): Boolean =
        origin != null && isTakosumiOrigin(origin, origins) && encodedPath !in ACCOUNTS_SIGN_IN_PATHS

    /** A Takosumi origin, also with a trailing dot in the host (the same server). */
    fun isTakosumiOrigin(origin: String, origins: ScreenOrigins): Boolean {
        val name = withoutTrailingDot(origin)
        return origins.accountsOrigins.any { withoutTrailingDot(it) == name }
    }

    /** `https://host.:443` → `https://host` for comparison. */
    fun withoutTrailingDot(origin: String): String = origin.replace(TRAILING_DOT, "")

    /**
     * [rawUrl] as it may be shared or handed to the browser: credential-named
     * query parameters with a value, undecodable pairs, empty pairs and a
     * fragment holding parameters are removed; the rest is kept as written.
     */
    fun shareable(rawUrl: String): String {
        val hash = rawUrl.indexOf('#')
        val beforeHash = if (hash < 0) rawUrl else rawUrl.substring(0, hash)
        val fragment = if (hash < 0) null else rawUrl.substring(hash + 1)
        val question = beforeHash.indexOf('?')
        val base = if (question < 0) beforeHash else beforeHash.substring(0, question)
        val kept = (if (question < 0) "" else beforeHash.substring(question + 1))
            .split('&')
            .filter { pair ->
                if (pair.isEmpty()) return@filter false
                val name = decode(pair.substringBefore('=')) ?: return@filter false
                val value = decode(if (pair.contains('=')) pair.substringAfter('=') else "") ?: return@filter false
                !isCredential(name, value)
            }
        return base +
            (if (kept.isEmpty()) "" else "?" + kept.joinToString("&")) +
            (if (fragment != null && !fragment.contains('=')) "#$fragment" else "")
    }

    private fun isCredential(name: String, value: String): Boolean =
        value.isNotBlank() && name.lowercase().filter { it in 'a'..'z' || it in '0'..'9' } in CREDENTIAL_QUERY_NAMES

    /** Exactly an https origin (`https://host[:port]`), not a shell host. */
    fun isHttpsOrigin(raw: String): Boolean {
        val origin = originOf(raw) ?: return false
        return origin == raw && raw.startsWith("https://") && !isShellHost(hostOf(origin))
    }

    /**
     * A page the screen may reopen at: https on the app's own origin, no user
     * info, no fragment, no credential-named query parameter with a value.
     * Web-home mode also accepts other app origins within this profile,
     * excluding the known temporary authorization/sign-in paths.
     */
    fun isRememberable(rawUrl: String, appOrigin: String, webHome: Boolean = false): Boolean {
        if (rawUrl.length > RESUME_URL_MAX_LENGTH || rawUrl.contains('#')) return false
        if (!rawUrl.startsWith("https://", ignoreCase = true)) return false
        val origin = originOf(rawUrl) ?: return false
        if ((!webHome && origin != appOrigin) || isShellHost(hostOf(origin))) return false
        val path = if (webHome) {
            val rawPath = runCatching { java.net.URI(rawUrl).rawPath }.getOrNull() ?: return false
            if (rawPath in ACCOUNTS_SIGN_IN_PATHS || rawPath == "/install" || rawPath == "/install/") return false
            rawPath
        } else {
            null
        }
        if (rawUrl.any { it.isWhitespace() }) return false
        val query = rawUrl.substringAfter('?', "")
        if (query.isEmpty()) return true
        val isNewPath = path == "/new" || path == "/new/"
        for (pair in query.split('&')) {
            if (pair.isEmpty()) continue
            val name = decode(pair.substringBefore('=')) ?: return false
            val value = decode(if (pair.contains('=')) pair.substringAfter('=') else "") ?: return false
            if (isCredential(name, value)) return false
            if (webHome) {
                val lower = name.lowercase()
                if (lower == "handoff_nonce" || lower == "return_uri" ||
                    (isNewPath && (lower == "source" || lower == "git"))
                ) return false
            }
        }
        return true
    }

    /** An Android applicationId, never Takosumi Mobile's own. */
    fun isAndroidPackage(raw: String?): Boolean {
        if (raw.isNullOrEmpty() || raw.length > CLIENT_IDENTIFIER_MAX_LENGTH) return false
        if (raw.equals(OWN_APP_ID, ignoreCase = true)) return false
        val segments = raw.split('.')
        return segments.size >= 2 && segments.all { PACKAGE_SEGMENT.matches(it) }
    }

    /** A publisher-domain https link (App Link). */
    fun isHttpsLink(raw: String?): Boolean {
        if (raw.isNullOrEmpty() || raw.length > CLIENT_LINK_MAX_LENGTH) return false
        if (!raw.startsWith("https://") || raw.any { it.isWhitespace() || it.isISOControl() }) {
            return false
        }
        val origin = originOf(raw) ?: return false
        return !isShellHost(hostOf(origin))
    }

    /** A custom-scheme link whose scheme Takosumi does not refuse. */
    fun isCustomSchemeLink(raw: String?): Boolean {
        if (raw.isNullOrEmpty() || raw.length > CLIENT_LINK_MAX_LENGTH) return false
        if (raw.any { it.isWhitespace() || it.isISOControl() }) return false
        val scheme = raw.substringBefore(':', "")
        return CUSTOM_SCHEME.matches(scheme) && scheme !in BLOCKED_CLIENT_SCHEMES
    }

    /** A declared app's name: short, no control, bidi or zero-width characters. */
    fun isClientName(raw: String?): Boolean {
        val name = raw?.trim() ?: return false
        if (name.isEmpty() || name.codePointCount(0, name.length) > 64) return false
        return name.none { character ->
            character.isISOControl() ||
                character in '\u200B'..'\u200F' ||
                character in '\u202A'..'\u202E' ||
                character in '\u2066'..'\u2069' ||
                character == '\uFEFF'
        }
    }

    fun isHexColor(raw: String?): Boolean = raw != null && HEX_COLOR.matches(raw)

    private const val INSTALL_HANDOFF_MAX_LENGTH = 4_096
    private val ALLOWED_INSTALL_PARAMS = setOf(
        "source", "git", "ref", "sourcePath", "path", "name", "product", "return_uri", "handoff_nonce",
    )
    private val UNSAFE_RETURN_URI_SCHEMES = setOf(
        "javascript", "data", "vbscript", "blob", "file", "about", "filesystem", "view-source",
        "http", "intent", "content", "mailto", "tel", "sms", "facetime",
        "itms", "itms-apps", "itms-services", "market", "app-settings", "prefs", "shortcuts",
        "ftp", "ws", "wss", "takosumi", "web+takosumi",
    )
    private val HANDOFF_PRODUCT_PATTERN = Regex("^[a-z0-9][a-z0-9._:-]{0,63}$")
    private val HANDOFF_NONCE_PATTERN = Regex("^[A-Za-z0-9._-]{16,128}$")
    private val RETURN_URI_SCHEME_PATTERN = Regex("^[a-z][a-z0-9+.-]*$")
    private val DRIVE_PREFIX_PATTERN = Regex("^[A-Za-z]:")

    private fun utf8ByteLength(value: String): Int =
        value.toByteArray(Charsets.UTF_8).size

    private fun hasUnsafeInstallBytes(value: String): Boolean =
        value.any { it.code <= 0x1f || it.code == 0x7f }

    private fun isCanonicalRepoDirPath(value: String): Boolean {
        if (value.isEmpty() || value.trim() != value || utf8ByteLength(value) > 1_024 ||
            value.startsWith("/") || value.startsWith("./") || value.endsWith("/") ||
            value.contains('\\') || value.contains('\u0000') || DRIVE_PREFIX_PATTERN.containsMatchIn(value)
        ) return false
        if (value == ".") return true
        return value.split('/').none { it.isEmpty() || it == "." || it == ".." }
    }

    private fun isValidHandoffReturnUri(value: String): Boolean {
        if (value.isEmpty() || utf8ByteLength(value) > 2_048 || value.trim() != value ||
            hasUnsafeInstallBytes(value) || value.contains('?') || value.contains('#')
        ) return false
        val sep = value.indexOf("://")
        if (sep <= 0) return false
        val scheme = value.substring(0, sep).lowercase()
        if (!RETURN_URI_SCHEME_PATTERN.matches(scheme) || scheme in UNSAFE_RETURN_URI_SCHEMES) return false
        val after = value.substring(sep + 3)
        if (after.isEmpty()) return false
        val authority = after.takeWhile { it != '/' && it != '?' && it != '#' && it != '\\' }
        if (authority.contains('@')) return false
        val uri = runCatching { java.net.URI(value) }.getOrNull() ?: return false
        if (uri.rawUserInfo != null || uri.rawQuery != null || uri.rawFragment != null) return false
        if (scheme == "https") {
            return !uri.host.isNullOrEmpty()
        }
        val path = uri.rawPath?.trimStart('/') ?: ""
        return !uri.host.isNullOrEmpty() || !uri.rawAuthority.isNullOrEmpty() || path.isNotEmpty()
    }

    private fun isValidHttpsGitUrl(value: String): Boolean {
        if (value.isEmpty() || value.trim() != value || !value.startsWith("https://") ||
            utf8ByteLength(value) > 2_048 || hasUnsafeInstallBytes(value) ||
            value.contains('?') || value.contains('#') || hasRawUserInfo(value)
        ) return false
        val uri = runCatching { java.net.URI(value) }.getOrNull() ?: return false
        val path = uri.rawPath ?: return false
        return uri.scheme.equals("https", ignoreCase = true) &&
            !uri.host.isNullOrEmpty() &&
            uri.rawUserInfo == null &&
            uri.rawQuery == null &&
            uri.rawFragment == null &&
            path != "/" && path.length > 1
    }

    private fun parsePackedSource(value: String): Pair<Boolean, Boolean>? {
        if (value.isEmpty() || value.trim() != value || utf8ByteLength(value) > 2_048 ||
            hasUnsafeInstallBytes(value) || !value.startsWith("git::")
        ) return null
        val rest = value.removePrefix("git::")
        if (rest.contains('#')) return null
        val baseAndSubdir: String
        var hasRef = false
        val qIdx = rest.indexOf('?')
        if (qIdx >= 0) {
            baseAndSubdir = rest.substring(0, qIdx)
            val query = rest.substring(qIdx + 1)
            val pairs = query.split('&').filter { it.isNotEmpty() }
            if (pairs.size != 1) return null
            val sep = pairs[0].indexOf('=')
            val key = decode(if (sep < 0) pairs[0] else pairs[0].substring(0, sep)) ?: return null
            val refVal = decode(if (sep < 0) "" else pairs[0].substring(sep + 1)) ?: return null
            if (key != "ref" || refVal.isEmpty() || refVal.trim() != refVal ||
                utf8ByteLength(refVal) > 512 || hasUnsafeInstallBytes(refVal)
            ) return null
            hasRef = true
        } else {
            baseAndSubdir = rest
        }
        if (!baseAndSubdir.startsWith("https://")) return null
        val subdirIdx = baseAndSubdir.indexOf("//", startIndex = "https://".length)
        val gitPart: String
        var hasSubdir = false
        if (subdirIdx >= 0) {
            gitPart = baseAndSubdir.substring(0, subdirIdx)
            val subdir = baseAndSubdir.substring(subdirIdx + 2)
            if (!isCanonicalRepoDirPath(subdir)) return null
            hasSubdir = true
        } else {
            gitPart = baseAndSubdir
        }
        if (!isValidHttpsGitUrl(gitPart)) return null
        return hasSubdir to hasRef
    }

    /**
     * Strictly validates a same-origin Takosumi `/install?...` handoff URL
     * against the 9-parameter whitelist. Allowed on WebHome opens only when
     * `resume == false`.
     */
    fun isWebHomeInstallUrl(raw: String): Boolean {
        if (raw.isEmpty() || utf8ByteLength(raw) > INSTALL_HANDOFF_MAX_LENGTH ||
            raw.trim() != raw || hasUnsafeInstallBytes(raw) || raw.contains('#')
        ) return false
        if (!raw.startsWith("https://", ignoreCase = true)) return false
        val origin = originOf(raw) ?: return false
        if (isShellHost(hostOf(origin))) return false
        val uri = runCatching { java.net.URI(raw) }.getOrNull() ?: return false
        if (uri.rawPath != "/install" || uri.rawFragment != null) return false
        val question = raw.indexOf('?')
        if (question < 0) return false
        val query = raw.substring(question + 1)
        if (query.isEmpty()) return false
        val seen = mutableSetOf<String>()
        var hasSource = false
        var sourceHasSubdir = false
        var sourceHasRef = false
        var hasGit = false
        var hasRef = false
        var hasPath = false
        var hasProduct = false
        var hasReturnUri = false
        var hasNonce = false
        for (pair in query.split('&')) {
            if (pair.isEmpty()) continue
            val sep = pair.indexOf('=')
            val key = decode(if (sep < 0) pair else pair.substring(0, sep)) ?: return false
            val value = decode(if (sep < 0) "" else pair.substring(sep + 1)) ?: return false
            if (key !in ALLOWED_INSTALL_PARAMS || !seen.add(key)) return false
            if (value.isEmpty() || utf8ByteLength(value) > INSTALL_HANDOFF_MAX_LENGTH ||
                value.trim() != value || hasUnsafeInstallBytes(value)
            ) return false
            when (key) {
                "source" -> {
                    val (sub, r) = parsePackedSource(value) ?: return false
                    hasSource = true
                    sourceHasSubdir = sub
                    sourceHasRef = r
                }
                "git" -> {
                    if (!isValidHttpsGitUrl(value)) return false
                    hasGit = true
                }
                "ref" -> {
                    if (utf8ByteLength(value) > 512) return false
                    hasRef = true
                }
                "name" -> {
                    if (utf8ByteLength(value) > 96) return false
                }
                "sourcePath" -> if (!isCanonicalRepoDirPath(value)) return false
                "path" -> {
                    if (!isCanonicalRepoDirPath(value)) return false
                    hasPath = true
                }
                "product" -> {
                    if (!HANDOFF_PRODUCT_PATTERN.matches(value)) return false
                    hasProduct = true
                }
                "return_uri" -> {
                    if (!isValidHandoffReturnUri(value)) return false
                    hasReturnUri = true
                }
                "handoff_nonce" -> {
                    if (!HANDOFF_NONCE_PATTERN.matches(value)) return false
                    hasNonce = true
                }
                else -> return false
            }
        }
        if (hasSource == hasGit) return false
        if ((sourceHasSubdir && hasPath) || (sourceHasRef && hasRef)) return false
        if (hasProduct != hasReturnUri) return false
        if (hasNonce && !hasProduct) return false
        return true
    }

    private fun hostOf(origin: String): String =
        origin.substringAfter("://").let { authority ->
            if (authority.startsWith("[")) authority.substringBefore(']') + "]"
            else authority.substringBefore(':')
        }

    private fun decode(part: String): String? = try {
        URLDecoder.decode(part, "UTF-8")
    } catch (_: IllegalArgumentException) {
        null
    }
}
