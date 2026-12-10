package com.takosumi.appscreen

import android.graphics.Bitmap
import android.os.SystemClock
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.test.core.app.ActivityScenario
import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.platform.app.InstrumentationRegistry
import java.io.ByteArrayInputStream
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import org.json.JSONTokener
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith

/** Actual ordinary WebView Blob transport, synthetic HTTPS document, no account or provider. */
@RunWith(AndroidJUnit4::class)
class BlobReaderWebViewTest {
    private val instrumentation = InstrumentationRegistry.getInstrumentation()
    private val page = "https://fixture.example/editor"
    private val expected = "Original WebView Blob response\n".toByteArray(Charsets.UTF_8)

    private fun main(block: () -> Unit) = instrumentation.runOnMainSync(block)

    @Test fun readsOnlyTheCurrentUnrevokedBlobInTheActualWebView() {
        val key = "test:blob:${UUID.randomUUID()}"
        val request = ScreenRequest(key, page, "Blob fixture", scope = key)
        val loaded = CountDownLatch(1)
        val complete = CountDownLatch(1)
        var bytes: ByteArray? = null
        var failed = false
        var reader: AppScreenBlobReader? = null
        ActivityScenario.launch<AppScreenActivity>(
            AppScreenLaunch.documentIntent(instrumentation.targetContext, request),
        ).use {
            var selected: WebView? = null
            main { selected = AppScreenRegistry.get(key)?.webView }
            val view = selected ?: error("Screen WebView missing")
            main {
                val delegate = view.webViewClient
                view.stopLoading()
                view.webViewClient = object : WebViewClient() {
                    override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
                        if (request.isForMainFrame && request.url.toString() == page) {
                            WebResourceResponse("text/html", "utf-8", 200, "OK", emptyMap(),
                                ByteArrayInputStream("<!doctype html><title>Blob fixture</title>".toByteArray()))
                        } else delegate.shouldInterceptRequest(view, request)
                    override fun onPageStarted(view: WebView, url: String?, icon: Bitmap?) =
                        delegate.onPageStarted(view, url, icon)
                    override fun onPageCommitVisible(view: WebView, url: String?) =
                        delegate.onPageCommitVisible(view, url)
                    override fun onPageFinished(view: WebView, url: String?) {
                        delegate.onPageFinished(view, url)
                        if (url == page && view.url == page) loaded.countDown()
                    }
                }
                view.loadUrl(page)
            }
            assertTrue("Synthetic HTTPS page did not finish", loaded.await(20, TimeUnit.SECONDS))
            main {
                assertEquals(page, view.url)
                view.evaluateJavascript(
                    "URL.createObjectURL(new Blob(['Original WebView Blob response\\n'],{type:'text/plain'}))",
                ) { raw ->
                    val url = JSONTokener(raw).nextValue() as String
                    reader = AppScreenBlobReader(
                        view, url, page, page, "fixture${SystemClock.elapsedRealtime()}",
                        valid = { view.url == page },
                        complete = { bytes = it; complete.countDown() },
                        failed = { failed = true; complete.countDown() },
                    ).also { it.start() }
                }
            }
            assertTrue("WebView Blob read did not settle", complete.await(20, TimeUnit.SECONDS))
            main { reader?.cancel() }
            assertFalse("Actual WebView Blob read failed", failed)
            assertArrayEquals(expected, bytes)
        }
    }
}
