package com.takosumi.appscreen

import android.net.Uri
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], manifest = Config.NONE)
class AppScreenDownloadRulesTest {
    private val app = "https://app.example/start"
    private val page = "https://app.example/editor"

    @Test fun acceptsOnlyBlobFromCommittedAppOrigin() {
        assertTrue(AppScreenDownloadRules.sameOriginBlob("blob:https://app.example/1234", page, app))
        for (raw in listOf(
            "blob:https://app.example.evil/1234", "blob:http://app.example/1234",
            "blob:https://other.example/1234", "blob:null/1234",
            "blob:https://app.example/", "blob:https://app.example/1234#fragment",
            "blob:https://app.example/1234?query", "blob:https://app.example/1234\\path",
        )) assertFalse(raw, AppScreenDownloadRules.sameOriginBlob(raw, page, app))
        assertFalse(AppScreenDownloadRules.sameOriginBlob("blob:https://app.example/1234", "https://accounts.example/signin", app))
        assertFalse(AppScreenDownloadRules.sameOriginBlob("blob:https://app.example/1234", page, "https://other.example/start"))
    }

    @Test fun sanitizesPickerMetadataAndRejectsNonDocumentUris() {
        assertEquals("image/png", AppScreenDownloadRules.mime("image/png"))
        assertEquals("application/octet-stream", AppScreenDownloadRules.mime("bad\nheader"))
        assertEquals("image.png", AppScreenDownloadRules.fileName("attachment; filename=\"../image.png\""))
        assertEquals("download.bin", AppScreenDownloadRules.fileName("attachment; filename=\"..\""))
        assertTrue(AppScreenDownloadRules.selectedDocument(Uri.parse("content://documents.example/file")))
        assertFalse(AppScreenDownloadRules.selectedDocument(Uri.parse("file:///private/file")))
    }

    @Test fun writeExportStreamFailsWhenDestinationThrowsOnClose() {
        val payload = "hello-export".toByteArray()
        val okBuffer = java.io.ByteArrayOutputStream()
        assertTrue(AppScreenDownloadRules.writeExportStream(okBuffer, payload) { false })
        assertArrayEquals(payload, okBuffer.toByteArray())

        val throwingOnClose = object : java.io.ByteArrayOutputStream() {
            override fun close() {
                throw java.io.IOException("disk full on commit")
            }
        }
        assertFalse(AppScreenDownloadRules.writeExportStream(throwingOnClose, payload) { false })
        assertFalse(AppScreenDownloadRules.writeExportStream(null, payload) { false })
        assertFalse(AppScreenDownloadRules.writeExportStream(java.io.ByteArrayOutputStream(), payload) { true })
    }
}
