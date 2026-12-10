package com.takosumi.appscreen

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.util.Base64
import android.webkit.WebView
import java.io.ByteArrayOutputStream
import org.json.JSONObject

/** A single, bounded read from the current page's Blob URL. No native JS endpoint. */
internal class AppScreenBlobReader(
    private val view: WebView,
    private val url: String,
    private val page: String,
    private val appUrl: String,
    private val token: String,
    private val valid: () -> Boolean,
    private val complete: (ByteArray) -> Unit,
    private val failed: () -> Unit,
) {
    private val bytes = ByteArrayOutputStream()
    private val handler = Handler(Looper.getMainLooper())
    private var canceled = false
    private var startedAt = 0L

    fun start() {
        if (startedAt != 0L || !AppScreenDownloadRules.sameOriginBlob(url, page, appUrl) || !valid()) {
            failed()
            return
        }
        startedAt = SystemClock.elapsedRealtime()
        val key = JSONObject.quote(token)
        val target = JSONObject.quote(url)
        val committed = JSONObject.quote(page)
        val origin = JSONObject.quote(AppScreenRules.originOf(page))
        // Only this exact, committed document gets a temporary JS object. It
        // holds a response reader, not a callable bridge or native capability.
        val script = """
            (function(){
              if(location.href!==$committed || location.origin!==$origin || window[$key]) return {status:'error'};
              const s={status:'loading',total:0,reader:null,chunk:null,offset:0}; window[$key]=s;
              fetch($target,{credentials:'same-origin',redirect:'error'}).then(r=>{
                if(!r.ok || r.redirected || r.url!==$target || !r.body) throw Error('response');
                s.reader=r.body.getReader(); s.status='ready';
              }).catch(()=>{s.status='error'});
              return {status:'start'};
            })()
        """.trimIndent()
        view.evaluateJavascript(script) { raw ->
            if (!current() || raw.length > 256 || runCatching { JSONObject(raw).optString("status") }.getOrNull() != "start") {
                error()
            } else poll()
        }
    }

    fun cancel() {
        if (canceled) return
        canceled = true
        // Do not inject into a different page after navigation or a WebView
        // swap. An unloaded document discards this transient state itself.
        if (view.url != page) return
        val key = JSONObject.quote(token)
        view.evaluateJavascript(
            "(function(){const s=window[$key];if(s){try{s.reader&&s.reader.cancel()}catch(_){}delete window[$key]}})()",
            null,
        )
    }

    private fun current(): Boolean = !canceled && valid() && view.url == page &&
        SystemClock.elapsedRealtime() - startedAt <= TIMEOUT_MS

    private fun error() {
        if (canceled) return
        cancel()
        failed()
    }

    private fun poll() {
        if (!current()) return error()
        val key = JSONObject.quote(token)
        val script = """
            (function(){
              const s=window[$key]; if(!s) return {status:'error'};
              if(s.status==='ready') {
                s.status='reading';
                s.reader.read().then(x=>{
                  if(x.done){s.status='done';return;}
                  if(!x.value || s.total+x.value.byteLength>${AppScreenDownloadRules.MAX_BYTES}) {
                    s.status='error';s.reader.cancel();return;
                  }
                  s.total+=x.value.byteLength;s.chunk=x.value;s.offset=0;s.status='chunk';
                }).catch(()=>{s.status='error'});
                return {status:'wait'};
              }
              if(s.status==='chunk') {
                const end=Math.min(s.offset+${AppScreenDownloadRules.CHUNK_BYTES},s.chunk.byteLength);
                const part=s.chunk.subarray(s.offset,end);s.offset=end;
                const data=btoa(String.fromCharCode.apply(null,part));
                if(s.offset===s.chunk.byteLength){s.chunk=null;s.status='ready';}
                return {status:'chunk',data:data,count:part.byteLength};
              }
              return {status:s.status};
            })()
        """.trimIndent()
        view.evaluateJavascript(script) { raw ->
            if (!current() || raw.length > MAX_RESULT_CHARS) return@evaluateJavascript error()
            val result = runCatching { JSONObject(raw) }.getOrNull()
            when (result?.optString("status")) {
                "wait", "loading", "reading" -> handler.postDelayed({ poll() }, 25L)
                "chunk" -> {
                    val decoded = runCatching { Base64.decode(result.optString("data"), Base64.NO_WRAP) }.getOrNull()
                    if (decoded == null || decoded.isEmpty() || decoded.size > AppScreenDownloadRules.CHUNK_BYTES ||
                        decoded.size != result.optInt("count", -1) ||
                        bytes.size() + decoded.size > AppScreenDownloadRules.MAX_BYTES) {
                        error()
                    } else {
                        bytes.write(decoded)
                        poll()
                    }
                }
                "done" -> {
                    cancel()
                    complete(bytes.toByteArray())
                }
                else -> error()
            }
        }
    }

    private companion object {
        const val TIMEOUT_MS = 60_000L
        const val MAX_RESULT_CHARS = 64_000
    }
}
