package expo.modules.feedoctools

import android.content.ClipData
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.pdf.PdfRenderer
import android.net.Uri
import android.os.Build
import android.os.ParcelFileDescriptor
import androidx.core.content.FileProvider
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileOutputStream
import kotlin.math.min
import kotlin.math.roundToInt

class FeeDocFileProvider : FileProvider()

class FeeDocToolsModule : Module() {
  private fun context() = appContext.reactContext ?: error("Vaani is not ready. Try again.")

  private fun resolveScopedFile(fileUri: String): File {
    val ctx = context()
    val parsed = Uri.parse(fileUri)
    val rawPath = when (parsed.scheme) {
      "file" -> parsed.path
      null, "" -> fileUri
      else -> error("Unsupported fee document URI scheme.")
    }
    require(!rawPath.isNullOrBlank()) { "Invalid fee structure file path." }
    val file = File(rawPath).canonicalFile
    val allowedRoot = File(ctx.cacheDir, "fee-structures").canonicalFile
    val rootPrefix = allowedRoot.path + File.separator
    require(file.path.startsWith(rootPrefix)) {
      "Fee structure file must be inside Vaani's private fee cache."
    }
    require(file.isFile && file.length() > 0L) {
      "Fee structure file is missing or empty. Please reload and try again."
    }
    return file
  }

  private fun grantReadToTargets(
    pm: PackageManager,
    ctx: android.content.Context,
    intent: Intent,
    contentUri: Uri
  ) {
    val resolved = if (Build.VERSION.SDK_INT >= 33) {
      pm.queryIntentActivities(intent, PackageManager.ResolveInfoFlags.of(PackageManager.MATCH_DEFAULT_ONLY.toLong()))
    } else {
      @Suppress("DEPRECATION")
      pm.queryIntentActivities(intent, PackageManager.MATCH_DEFAULT_ONLY)
    }
    for (info in resolved) {
      val pkg = info.activityInfo?.packageName ?: continue
      try {
        ctx.grantUriPermission(pkg, contentUri, Intent.FLAG_GRANT_READ_URI_PERMISSION)
      } catch (_: Exception) {
        // Ignore individual package permission edge cases; ClipData + Intent flag still applies.
      }
    }
  }

  override fun definition() = ModuleDefinition {
    Name("FeeDocTools")

    AsyncFunction("renderPdfPages") { fileUri: String, maxWidthPx: Int, maxPages: Int ->
      val pdfFile = resolveScopedFile(fileUri)
      val outDir = File(pdfFile.parentFile, "pdf-pages").apply { mkdirs() }
      val clampedMaxWidth = maxWidthPx.coerceIn(600, 1600)
      val clampedMaxPages = maxPages.coerceIn(1, 20)
      val pages = mutableListOf<Map<String, Any>>()
      var totalCount = 0

      ParcelFileDescriptor.open(pdfFile, ParcelFileDescriptor.MODE_READ_ONLY).use { pfd ->
        PdfRenderer(pfd).use { renderer ->
          totalCount = renderer.pageCount
          val renderCount = min(totalCount, clampedMaxPages)
          for (i in 0 until renderCount) {
            val outFile = File(outDir, "page-${i + 1}.jpg")
            if (outFile.isFile && outFile.length() > 0L) {
              val opts = BitmapFactory.Options().apply { inJustDecodeBounds = true }
              BitmapFactory.decodeFile(outFile.path, opts)
              if (opts.outWidth > 0 && opts.outHeight > 0) {
                pages.add(
                  mapOf(
                    "pageNumber" to (i + 1),
                    "uri" to Uri.fromFile(outFile).toString(),
                    "width" to opts.outWidth,
                    "height" to opts.outHeight
                  )
                )
                continue
              }
            }

            renderer.openPage(i).use { page ->
              val srcW = page.width.coerceAtLeast(1)
              val srcH = page.height.coerceAtLeast(1)
              var scale = clampedMaxWidth.toFloat() / srcW.toFloat()
              if (srcH * scale > 2800f) {
                scale = 2800f / srcH.toFloat()
              }
              val outW = (srcW * scale).roundToInt().coerceAtLeast(1)
              val outH = (srcH * scale).roundToInt().coerceAtLeast(1)

              val bitmap = Bitmap.createBitmap(outW, outH, Bitmap.Config.ARGB_8888)
              try {
                Canvas(bitmap).drawColor(Color.WHITE)
                page.render(bitmap, null, null, PdfRenderer.Page.RENDER_MODE_FOR_DISPLAY)
                val tmpFile = File(outDir, "page-${i + 1}.tmp.jpg")
                FileOutputStream(tmpFile).use { fos ->
                  bitmap.compress(Bitmap.CompressFormat.JPEG, 90, fos)
                }
                if (outFile.exists()) outFile.delete()
                if (!tmpFile.renameTo(outFile)) {
                  tmpFile.copyTo(outFile, overwrite = true)
                  tmpFile.delete()
                }
              } finally {
                bitmap.recycle()
              }

              pages.add(
                mapOf(
                  "pageNumber" to (i + 1),
                  "uri" to Uri.fromFile(outFile).toString(),
                  "width" to outW,
                  "height" to outH
                )
              )
            }
          }
        }
      }

      mapOf(
        "pageCount" to totalCount,
        "renderedCount" to pages.size,
        "pages" to pages
      )
    }

    AsyncFunction("shareFile") { fileUri: String, mimeType: String, subject: String?, text: String?, chooserTitle: String? ->
      val activity = appContext.currentActivity ?: error("Open Vaani before sharing a fee structure.")
      val file = resolveScopedFile(fileUri)
      val authority = "${activity.packageName}.feedoctools.files"
      val contentUri = FileProvider.getUriForFile(activity, authority, file)
      val cleanMime = mimeType.trim().ifBlank { "*/*" }

      val sendIntent = Intent(Intent.ACTION_SEND).apply {
        type = cleanMime
        putExtra(Intent.EXTRA_STREAM, contentUri)
        if (!subject.isNullOrBlank()) {
          putExtra(Intent.EXTRA_SUBJECT, subject)
        }
        if (!text.isNullOrBlank()) {
          putExtra(Intent.EXTRA_TEXT, text)
        }
        clipData = ClipData.newUri(activity.contentResolver, subject ?: file.name, contentUri)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }

      grantReadToTargets(activity.packageManager, activity, sendIntent, contentUri)

      val title = chooserTitle?.trim()?.ifBlank { null } ?: "Share Fee Structure"
      val chooser = Intent.createChooser(sendIntent, title).apply {
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      activity.startActivity(chooser)
      true
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("openFile") { fileUri: String, mimeType: String ->
      val activity = appContext.currentActivity ?: error("Open Vaani before opening this document.")
      val file = resolveScopedFile(fileUri)
      val authority = "${activity.packageName}.feedoctools.files"
      val contentUri = FileProvider.getUriForFile(activity, authority, file)
      val cleanMime = mimeType.trim().ifBlank { "*/*" }

      val viewIntent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(contentUri, cleanMime)
        clipData = ClipData.newUri(activity.contentResolver, file.name, contentUri)
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }

      grantReadToTargets(activity.packageManager, activity, viewIntent, contentUri)

      val chooser = Intent.createChooser(viewIntent, "Open Fee Structure").apply {
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      activity.startActivity(chooser)
      true
    }.runOnQueue(Queues.MAIN)
  }
}
