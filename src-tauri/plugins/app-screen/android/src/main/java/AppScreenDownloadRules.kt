package com.takosumi.appscreen

import android.net.Uri
import java.io.OutputStream

/** Only a Blob created by the currently committed app origin is exportable. */
internal object AppScreenDownloadRules {
    const val MAX_BYTES = 16 * 1024 * 1024
    const val CHUNK_BYTES = 24 * 1024

    fun sameOriginBlob(raw: String, page: String, appUrl: String): Boolean {
        if (raw.length > 2_048 || raw.any { it.code < 0x20 }) return false
        val origin = AppScreenRules.originOf(page) ?: return false
        if (!origin.startsWith("https://") || origin != AppScreenRules.originOf(appUrl)) return false
        if (!raw.startsWith("blob:$origin/")) return false
        val suffix = raw.removePrefix("blob:$origin/")
        return suffix.isNotEmpty() && suffix.none { it == '#' || it == '?' || it == '\\' || it.code < 0x20 }
    }

    fun mime(raw: String?): String = raw?.trim()?.takeIf {
        it.length in 1..100 && it.matches(Regex("[A-Za-z0-9][A-Za-z0-9!#\$&^_.+-]*/[A-Za-z0-9][A-Za-z0-9!#\$&^_.+-]*"))
    } ?: "application/octet-stream"

    fun fileName(contentDisposition: String?): String {
        val named = contentDisposition?.let {
            Regex("(?:^|;)\\s*filename\\s*=\\s*(?:\"([^\"]*)\"|([^;]*))", RegexOption.IGNORE_CASE)
                .find(it)?.let { match -> match.groupValues[1].ifEmpty { match.groupValues[2] } }
        }?.trim().orEmpty()
        val plain = named.filter { it.code >= 0x20 && it != '/' && it != '\\' && it != ':' }
            .trim().trimStart('.')
        return plain.takeIf { it.isNotEmpty() && it.codePointCount(0, it.length) <= 80 } ?: "download.bin"
    }

    fun selectedDocument(uri: Uri?): Boolean = uri?.scheme == "content" && !uri.authority.isNullOrBlank()

    /**
     * Writes [data] to [stream] and reports success only after flush and close
     * both succeed without cancellation or exception.
     */
    fun writeExportStream(stream: OutputStream?, data: ByteArray, canceled: () -> Boolean): Boolean {
        if (stream == null) return false
        var completed = false
        try {
            stream.use { output ->
                var offset = 0
                while (offset < data.size && !canceled()) {
                    val count = minOf(32 * 1024, data.size - offset)
                    output.write(data, offset, count)
                    offset += count
                }
                output.flush()
                completed = offset == data.size && !canceled()
            }
            return completed
        } catch (_: Exception) {
            return false
        }
    }
}
