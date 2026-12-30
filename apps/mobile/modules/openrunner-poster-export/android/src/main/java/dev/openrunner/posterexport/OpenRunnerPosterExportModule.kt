package dev.openrunner.posterexport

import android.Manifest
import android.app.Activity
import android.content.ContentValues
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.media.MediaScannerConnection
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Looper
import android.provider.MediaStore
import android.view.View
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.ReactContext
import com.facebook.react.uimanager.UIManagerHelper
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

class OpenRunnerPosterExportModule : Module() {

  private data class CapturedBitmap(
    val bitmap: Bitmap,
    val width: Int,
    val height: Int,
  )

  override fun definition() = ModuleDefinition {
    Name("OpenRunnerPosterExport")

    AsyncFunction("captureViewToPngAsync") Coroutine {
        viewTag: Int,
        filename: String,
        targetWidth: Int,
        backgroundColorHex: String?,
      ->
      val context = appContext.reactContext
        ?: throw IllegalStateException("React context is unavailable.")
      val activity = appContext.currentActivity
        ?: throw IllegalStateException("Current activity is unavailable.")
      if (viewTag <= 0) {
        throw IllegalArgumentException("Invalid viewTag: $viewTag")
      }

      withContext(Dispatchers.IO) {
        var bitmap: Bitmap? = null
        try {
          val captured = captureViewBitmapOnUiThread(
            activity = activity,
            reactContext = context as? ReactContext,
            viewTag = viewTag,
            targetWidth = targetWidth,
            backgroundColorHex = backgroundColorHex,
          )
          bitmap = captured.bitmap

          val safeFilename = sanitizePngFilename(filename)
          val exportDir = File(context.cacheDir, EXPORT_SUBDIR).apply { mkdirs() }
          val outFile = File(exportDir, safeFilename)

          FileOutputStream(outFile).use { fos ->
            val ok = bitmap.compress(Bitmap.CompressFormat.PNG, 100, fos)
            if (!ok) {
              throw IllegalStateException("Failed to encode PNG bitmap.")
            }
            fos.flush()
          }

          mapOf(
            "uri" to "file://${outFile.absolutePath}",
            "width" to captured.width,
            "height" to captured.height,
            "byteSize" to outFile.length(),
          )
        } finally {
          bitmap?.let {
            if (!it.isRecycled) {
              it.recycle()
            }
          }
        }
      }
    }

    AsyncFunction("savePngToGalleryAsync") Coroutine { fileUri: String, displayName: String ->
      val context = appContext.reactContext
        ?: throw IllegalStateException("React context is unavailable.")

      withContext(Dispatchers.IO) {
        savePngToGalleryInternal(context, fileUri, displayName)
      }
    }
  }

  private fun captureViewBitmapOnUiThread(
    activity: Activity,
    reactContext: ReactContext?,
    viewTag: Int,
    targetWidth: Int,
    backgroundColorHex: String?,
  ): CapturedBitmap {
    val resultRef = AtomicReference<CapturedBitmap?>(null)
    val errorRef = AtomicReference<Throwable?>(null)

    val drawBlock = {
      try {
        val view = resolveTargetView(activity, reactContext, viewTag)
          ?: throw IllegalStateException("Unable to resolve native view for tag $viewTag.")

        val viewW = view.width
        val viewH = view.height
        if (viewW <= 0 || viewH <= 0) {
          throw IllegalStateException(
            "Target view has zero dimensions (${viewW}x${viewH}). Ensure it is laid out before capture.",
          )
        }

        val clampedTargetW = targetWidth.coerceIn(MIN_TARGET_WIDTH, MAX_TARGET_WIDTH)
        val baseScale = clampedTargetW.toFloat() / viewW.toFloat()
        val outW = clampedTargetW
        val rawOutH = (viewH * baseScale).roundToInt()
        val outH = rawOutH.coerceIn(MIN_TARGET_HEIGHT, MAX_TARGET_HEIGHT)

        // Preserve full view aspect without cropping if clamped on extreme aspect ratios
        val drawScale = if (rawOutH > MAX_TARGET_HEIGHT) {
          outH.toFloat() / viewH.toFloat()
        } else {
          baseScale
        }
        val offsetX = ((outW - viewW * drawScale) / 2f).coerceAtLeast(0f)
        val offsetY = ((outH - viewH * drawScale) / 2f).coerceAtLeast(0f)

        val bitmap = Bitmap.createBitmap(outW, outH, Bitmap.Config.ARGB_8888)
        try {
          val canvas = Canvas(bitmap)
          if (!backgroundColorHex.isNullOrBlank()) {
            val bgColor = parseSafeColor(backgroundColorHex.trim())
            if (bgColor != null) {
              canvas.drawColor(bgColor)
            }
          }
          val saveCount = canvas.save()
          if (offsetX > 0f || offsetY > 0f) {
            canvas.translate(offsetX, offsetY)
          }
          canvas.scale(drawScale, drawScale)
          view.draw(canvas)
          canvas.restoreToCount(saveCount)
          resultRef.set(CapturedBitmap(bitmap = bitmap, width = outW, height = outH))
        } catch (t: Throwable) {
          if (!bitmap.isRecycled) {
            bitmap.recycle()
          }
          throw t
        }
      } catch (t: Throwable) {
        errorRef.set(t)
      }
    }

    if (Looper.myLooper() == Looper.getMainLooper()) {
      drawBlock()
    } else {
      val latch = CountDownLatch(1)
      activity.runOnUiThread {
        try {
          drawBlock()
        } finally {
          latch.countDown()
        }
      }
      val completed = latch.await(CAPTURE_TIMEOUT_SECONDS, TimeUnit.SECONDS)
      if (!completed) {
        throw IllegalStateException("Timed out waiting for UI thread to render poster bitmap.")
      }
    }

    errorRef.get()?.let { throw it }
    return resultRef.get()
      ?: throw IllegalStateException("Poster capture produced an empty result.")
  }

  private fun resolveTargetView(
    activity: Activity,
    reactContext: ReactContext?,
    viewTag: Int,
  ): View? {
    // 1. Direct lookup on Activity decorView (fast path on Fabric where view.id == reactTag)
    val decorMatch = activity.window?.decorView?.findViewById<View>(viewTag)
    if (decorMatch != null) {
      return decorMatch
    }

    // 2. Fabric / Paper UIManager lookup (also resolves views rendered inside Android Modal dialogs)
    if (reactContext != null) {
      try {
        val uiManager = UIManagerHelper.getUIManagerForReactTag(reactContext, viewTag)
        val resolved = uiManager?.resolveView(viewTag)
        if (resolved != null) {
          return resolved
        }
      } catch (_: Throwable) {
        // Fall through
      }
    }

    return null
  }

  private fun savePngToGalleryInternal(
    context: Context,
    fileUri: String,
    displayName: String,
  ): Map<String, Any?> {
    val sourceFile = resolveLocalFile(fileUri)
      ?: throw IllegalArgumentException("Invalid local PNG file URI: $fileUri")
    if (!sourceFile.exists() || !sourceFile.isFile || sourceFile.length() <= 0L) {
      throw IllegalStateException("Captured PNG file does not exist or is empty.")
    }

    val safeDisplayName = sanitizePngFilename(displayName)
    val relativePath = "${Environment.DIRECTORY_PICTURES}/$GALLERY_ALBUM_NAME"

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
      val resolver = context.contentResolver
      val values = ContentValues().apply {
        put(MediaStore.Images.Media.DISPLAY_NAME, safeDisplayName)
        put(MediaStore.Images.Media.MIME_TYPE, "image/png")
        put(MediaStore.Images.Media.RELATIVE_PATH, relativePath)
        put(MediaStore.Images.Media.IS_PENDING, 1)
      }

      val itemUri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
        ?: throw IllegalStateException("Failed to create MediaStore gallery entry.")

      try {
        val outStream = resolver.openOutputStream(itemUri)
          ?: throw IllegalStateException("Failed to open gallery output stream.")
        sourceFile.inputStream().use { input ->
          outStream.use { output ->
            input.copyTo(output)
            output.flush()
          }
        }
        val completeValues = ContentValues().apply {
          put(MediaStore.Images.Media.IS_PENDING, 0)
        }
        resolver.update(itemUri, completeValues, null, null)

        return mapOf(
          "saved" to true,
          "uri" to itemUri.toString(),
          "displayName" to safeDisplayName,
          "relativePath" to relativePath,
        )
      } catch (t: Throwable) {
        try {
          resolver.delete(itemUri, null, null)
        } catch (_: Throwable) {
          // Ignore cleanup error
        }
        throw t
      }
    }

    // Legacy Android 7-9 (API 24-28): only write to public Pictures if permission is granted
    val hasLegacyWrite = ContextCompat.checkSelfPermission(
      context,
      Manifest.permission.WRITE_EXTERNAL_STORAGE,
    ) == PackageManager.PERMISSION_GRANTED

    if (!hasLegacyWrite) {
      return mapOf(
        "saved" to false,
        "displayName" to safeDisplayName,
        "relativePath" to relativePath,
        "message" to "Android 9 and lower requires storage permission to write directly to Pictures; use Share to save the PNG.",
      )
    }

    @Suppress("DEPRECATION")
    val publicPictures = Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_PICTURES)
    val albumDir = File(publicPictures, GALLERY_ALBUM_NAME).apply { mkdirs() }
    val destFile = File(albumDir, safeDisplayName)
    sourceFile.copyTo(destFile, overwrite = true)

    MediaScannerConnection.scanFile(
      context,
      arrayOf(destFile.absolutePath),
      arrayOf("image/png"),
      null,
    )

    return mapOf(
      "saved" to true,
      "uri" to "file://${destFile.absolutePath}",
      "displayName" to safeDisplayName,
      "relativePath" to relativePath,
    )
  }

  private fun resolveLocalFile(rawUri: String): File? {
    val trimmed = rawUri.trim()
    if (trimmed.isEmpty()) return null
    if (trimmed.startsWith("/")) {
      return File(trimmed)
    }
    val parsed = Uri.parse(trimmed)
    if (parsed.scheme == "file" && !parsed.path.isNullOrBlank()) {
      return File(parsed.path!!)
    }
    return null
  }

  private fun parseSafeColor(hex: String): Int? {
    return try {
      Color.parseColor(hex)
    } catch (_: IllegalArgumentException) {
      null
    }
  }

  private fun sanitizePngFilename(raw: String): String {
    val leaf = raw.substringAfterLast('/').substringAfterLast('\\').trim()
    val cleaned = leaf
      .replace(Regex("[^A-Za-z0-9._-]"), "-")
      .replace(Regex("-{2,}"), "-")
      .trim('-', '.')
    val base = if (cleaned.isEmpty()) {
      "openrunner-poster-${System.currentTimeMillis()}"
    } else {
      cleaned
    }
    return if (base.endsWith(".png", ignoreCase = true)) {
      base.dropLast(4) + ".png"
    } else {
      "$base.png"
    }
  }

  companion object {
    private const val EXPORT_SUBDIR = "openrunner_exports"
    private const val GALLERY_ALBUM_NAME = "openRunner"
    private const val MIN_TARGET_WIDTH = 540
    private const val MAX_TARGET_WIDTH = 1440
    private const val MIN_TARGET_HEIGHT = 540
    private const val MAX_TARGET_HEIGHT = 2560
    private const val CAPTURE_TIMEOUT_SECONDS = 10L
  }
}
