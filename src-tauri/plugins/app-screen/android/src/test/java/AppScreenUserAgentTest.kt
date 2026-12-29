package com.takosumi.appscreen

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class AppScreenUserAgentTest {
    @Test
    fun preservesStandardAndroidWebViewUserAgentWithoutRewritingIt() {
        val userAgent = "Mozilla/5.0 (Linux; Android 15; Pixel Build/ABCD; wv) Chrome/131.0.0.0 Mobile Safari/537.36"

        assertNull(appScreenWebHomeUserAgentOverride(userAgent))
    }

    @Test
    fun appendsOnlyGenericMarkerWhenStandardWebViewTokenIsAbsent() {
        val userAgent = "Mozilla/5.0 (Linux; Android 15) Chrome/131.0.0.0 Mobile Safari/537.36"

        assertEquals("$userAgent WebView", appScreenWebHomeUserAgentOverride(userAgent))
    }

    @Test
    fun doesNotDuplicateExistingGenericMarker() {
        assertNull(appScreenWebHomeUserAgentOverride("Example WebView"))
    }
}
