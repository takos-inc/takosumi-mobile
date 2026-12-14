package com.takosumi.appscreen

import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.util.Base64
import androidx.core.graphics.drawable.IconCompat

/** A bounded local PNG, or a native monogram. No URL or asset fetch is involved. */
internal object AppScreenHomeIcon {
    private const val MAX_ENCODED = 16 * 1024
    private val BASE64URL = Regex("^[A-Za-z0-9_-]+$")
    private val PNG_SIGNATURE = byteArrayOf(
        0x89.toByte(), 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
    )

    fun icon(offer: AppScreenHomeOffer): IconCompat =
        IconCompat.createWithAdaptiveBitmap(AppScreenIcons.adaptive(
            decodePng(offer.iconPng) ?: monogram(offer.name, offer.target),
        ))

    fun decodePng(encoded: String?): Bitmap? {
        if (encoded.isNullOrEmpty() || encoded.length > MAX_ENCODED ||
            encoded.length % 4 == 1 || !BASE64URL.matches(encoded)) return null
        val bytes = try {
            Base64.decode(encoded, Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP)
        } catch (_: IllegalArgumentException) {
            return null
        }
        if (bytes.size < PNG_SIGNATURE.size || !bytes.copyOfRange(0, PNG_SIGNATURE.size)
                .contentEquals(PNG_SIGNATURE)) return null
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
        // Robolectric leaves outMimeType null; the PNG signature above remains mandatory.
        if ((bounds.outMimeType != null && bounds.outMimeType != "image/png") ||
            bounds.outWidth !in 1..96 || bounds.outHeight !in 1..96) return null
        return BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
    }

    private fun monogram(name: String, target: AppScreenHomeTarget): Bitmap {
        val bitmap = Bitmap.createBitmap(96, 96, Bitmap.Config.ARGB_8888)
        val canvas = Canvas(bitmap)
        val hue = ((target.capsule + ":" + target.screen).hashCode().toLong() and 0xffffffffL) % 360
        canvas.drawColor(Color.HSVToColor(floatArrayOf(hue.toFloat(), 0.62f, 0.67f)))
        val glyph = name.firstOrNull { it.isLetterOrDigit() }?.uppercaseChar()?.toString() ?: "T"
        val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
            color = Color.WHITE
            textSize = 58f
            typeface = Typeface.DEFAULT_BOLD
            textAlign = Paint.Align.CENTER
        }
        canvas.drawText(glyph, 48f, 48f - (paint.ascent() + paint.descent()) / 2f, paint)
        return bitmap
    }
}
