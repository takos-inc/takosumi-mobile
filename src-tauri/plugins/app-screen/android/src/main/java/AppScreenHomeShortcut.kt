package com.takosumi.appscreen

import android.net.Uri

/** A launcher target inside one Web-home connection, never a browsing profile or a URL. */
internal data class AppScreenHomeTarget(val capsule: String, val screen: String) {
    fun resolverUrl(root: String): String =
        "${root}apps/${Uri.encode(capsule)}?launch=${Uri.encode(screen)}"

    companion object {
        private val ID = Regex("^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$")
        private const val MAX_LINK_LENGTH = 17_500

        fun validId(value: String): Boolean = ID.matches(value)

        fun fromParts(capsule: String?, screen: String?): AppScreenHomeTarget? =
            if (capsule != null && screen != null && validId(capsule) && validId(screen))
                AppScreenHomeTarget(capsule, screen) else null

        /** Only the exact first-party app page may offer a launcher shortcut. */
        fun fromLink(raw: String, currentPage: String, root: String): AppScreenHomeOffer? {
            if (raw.length > MAX_LINK_LENGTH || !ScreenRequest.isWebHomeUrl(root)) return null
            val link = Uri.parse(raw)
            if (link.scheme != "takosumi" || link.authority != "pin-app" ||
                !link.encodedPath.isNullOrEmpty() || link.encodedFragment != null
            ) return null
            val names = link.queryParameterNames
            if (
                !names.containsAll(setOf("capsule", "screen", "name")) ||
                !setOf("capsule", "screen", "name", "icon").containsAll(names) ||
                names.any { link.getQueryParameters(it).size != 1 }
            ) return null
            val target = fromParts(link.getQueryParameter("capsule"), link.getQueryParameter("screen")) ?: return null
            val name = link.getQueryParameter("name")?.trim() ?: return null
            if (name.isEmpty() || name.codePointCount(0, name.length) > 80 || name.codePoints().anyMatch {
                it in 0xd800..0xdfff || Character.isISOControl(it) ||
                    Character.getType(it) == Character.FORMAT.toInt() ||
                    Character.getType(it) == Character.LINE_SEPARATOR.toInt() ||
                    Character.getType(it) == Character.PARAGRAPH_SEPARATOR.toInt()
            }) return null
            val page = Uri.parse(currentPage)
            if (AppScreenRules.originOf(currentPage) != AppScreenRules.originOf(root) ||
                page.encodedPath != "/apps/${Uri.encode(target.capsule)}" ||
                page.encodedQuery != null || page.encodedFragment != null
            ) return null
            return AppScreenHomeOffer(target, name, link.getQueryParameter("icon"))
        }
    }
}

internal data class AppScreenHomeOffer(
    val target: AppScreenHomeTarget,
    val name: String,
    val iconPng: String?,
) {
    fun label(maxCodePoints: Int): String =
        name.substring(0, name.offsetByCodePoints(0, minOf(maxCodePoints, name.codePointCount(0, name.length))))
}
