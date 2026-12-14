package com.takosumi.appscreen

import android.graphics.Bitmap
import android.util.Base64
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import java.io.ByteArrayOutputStream

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE)
class AppScreenHomeShortcutTest {
    private val profile = "11111111-1111-4111-8111-111111111111"
    private val root = ScreenRequest(
        "web-home:$profile:https://sumi.example", "https://sumi.example/", "Work",
        profile = profile, webHome = true, scope = "web-home:$profile:https://sumi.example", resume = true,
    )

    @Test
    fun acceptsOnlyAGestureLinkFromTheExactCanonicalAppPage() {
        val link = "takosumi://pin-app?capsule=team%3Aone&screen=overview&name=Team%20One"
        val page = "https://sumi.example/apps/team%3Aone"
        val target = AppScreenHomeTarget("team:one", "overview")
        assertEquals(AppScreenHomeOffer(target, "Team One", null), AppScreenHomeTarget.fromLink(link, page, root.url))
        assertEquals("https://sumi.example/apps/team%3Aone?launch=overview", target.resolverUrl(root.url))
        val emojiName = "😀".repeat(80)
        val emojiOffer = AppScreenHomeTarget.fromLink(
            "takosumi://pin-app?capsule=team%3Aone&screen=overview&name=${android.net.Uri.encode(emojiName)}",
            page, root.url,
        )
        assertEquals(emojiName, emojiOffer?.name)
        assertEquals("😀".repeat(25), emojiOffer?.label(25))
        assertNull(AppScreenHomeTarget.fromLink(
            "takosumi://pin-app?capsule=team%3Aone&screen=overview&name=${android.net.Uri.encode(emojiName + "😀")}",
            page, root.url,
        ))
        for (badPage in listOf(
            "https://evil.example/apps/team%3Aone", "https://sumi.example/apps/other",
            "https://sumi.example/apps/team%3Aone?draft=1", "https://sumi.example/apps/team%3Aone/",
            "https://sumi.example/apps/team%3Aone#part",
        )) assertNull(AppScreenHomeTarget.fromLink(link, badPage, root.url))
        for (badLink in listOf(
            "takosumi://pin-app?capsule=team%3Aone&screen=overview&name=A&name=B",
            "takosumi://pin-app?capsule=team%3Aone&screen=overview&name=A&url=https://evil.example",
            "takosumi://pin-app?capsule=..%2Fother&screen=overview&name=A",
            "takosumi://pin-app?capsule=team%3Aone&screen=%20&name=A",
            "takosumi://pin-app?capsule=team%3Aone&screen=overview&name=A%0AB",
            "takosumi://pin-app/path?capsule=team%3Aone&screen=overview&name=A",
            "takosumi://pin-app?capsule=team%3Aone&screen=overview&name=A#fragment",
        )) assertNull(AppScreenHomeTarget.fromLink(badLink, page, root.url))
    }

    @Test
    fun optionalPngIsBoundedAndInvalidImagesUseTheNativeFallback() {
        fun encoded(size: Int, format: Bitmap.CompressFormat = Bitmap.CompressFormat.PNG): String {
            val bytes = ByteArrayOutputStream()
            Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
                .compress(format, 100, bytes)
            return Base64.encodeToString(bytes.toByteArray(), Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
        }
        val small = encoded(48)
        val link = "takosumi://pin-app?capsule=one&screen=main&name=One&icon=$small"
        val offer = AppScreenHomeTarget.fromLink(link, "https://sumi.example/apps/one", root.url)
        assertEquals(small, offer?.iconPng)
        assertNotNull(AppScreenHomeIcon.decodePng(small))
        assertNull(AppScreenHomeIcon.decodePng(encoded(128)))
        assertNull(AppScreenHomeIcon.decodePng(encoded(48, Bitmap.CompressFormat.JPEG)))
        assertNull(AppScreenHomeIcon.decodePng("A".repeat(16 * 1024 + 1)))
        assertNull(AppScreenHomeIcon.decodePng("abc="))
        assertNotNull(AppScreenHomeIcon.icon(AppScreenHomeOffer(AppScreenHomeTarget("one", "main"), "One", "invalid")))
    }

    @Test
    fun shortcutKeepsTheRootProfileAndASeparateStableIdentity() {
        val context = RuntimeEnvironment.getApplication()
        val target = AppScreenHomeTarget("capsule", "screen")
        val intent = AppScreenLaunch.homeShortcutIntent(context, root, target)
        assertEquals(root, AppScreenLaunch.parse(context, intent))
        assertEquals(target, AppScreenLaunch.homeShortcutTarget(intent))
        assertEquals(AppScreenLaunch.documentUri(root.key), intent.data)
        assertTrue(AppScreenShortcuts.homeAppShortcutId(root, target).startsWith("app-"))
        assertEquals(AppScreenShortcuts.homeAppShortcutId(root, target),
            AppScreenShortcuts.homeAppShortcutId(root.copy(title = "Renamed"), target))
        assertNotEquals(AppScreenShortcuts.homeAppShortcutId(root, target),
            AppScreenShortcuts.homeAppShortcutId(root.copy(profile = "22222222-2222-4222-8222-222222222222",
                key = "web-home:22222222-2222-4222-8222-222222222222:https://sumi.example"), target))
        assertNotEquals(AppScreenShortcuts.homeAppShortcutId(root, target),
            AppScreenShortcuts.homeAppShortcutId(root, target.copy(screen = "other")))
        intent.putExtra(AppScreenLaunch.EXTRA_HOME_SCREEN, "../other")
        assertNull(AppScreenLaunch.homeShortcutTarget(intent))
    }
}
