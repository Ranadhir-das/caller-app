package expo.modules.recordingsync

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.media.MediaMetadataRetriever
import android.net.Uri
import android.os.Build
import android.provider.DocumentsContract
import android.provider.OpenableColumns
import android.provider.Settings
import android.telecom.TelecomManager
import android.util.Log
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import java.io.File
import java.io.FileOutputStream
import java.security.MessageDigest
import java.util.Locale
import java.util.UUID
import java.util.concurrent.Executors

class RecordingSyncModule : Module() {
  companion object {
    private const val TAG = "RECORDING_SYNC"
    private const val REQ_PICK_FOLDER = 49101
    private const val REQ_PICK_AUDIO = 49102
    private const val MAX_FILE_BYTES = 30L * 1024L * 1024L
    private const val MIN_FILE_BYTES = 1024L
    private val ALLOWED_EXTENSIONS = setOf(
      "m4a", "mp4", "mp3", "amr", "awb", "3gp", "3gpp",
      "aac", "wav", "ogg", "oga", "opus", "webm"
    )
    private val PRIORITY_SUBFOLDERS = setOf(
      "call recordings", "call", "call_rec", "callrecord",
      "callrecords", "phonerecord", "recordings", "sound_recorder"
    )
  }

  private val ioExecutor = Executors.newSingleThreadExecutor { runnable ->
    Thread(runnable, "vaani-recording-sync-io").apply {
      priority = Thread.NORM_PRIORITY - 1
      isDaemon = true
    }
  }

  @Volatile private var pendingFolderPromise: Promise? = null
  @Volatile private var pendingAudioPromise: Promise? = null
  @Volatile private var consumedInitialAudioUri: String? = null

  private fun ctx(): Context = appContext.reactContext ?: error("Vaani context is not ready.")

  override fun definition() = ModuleDefinition {
    Name("RecordingSync")

    Events("onAudioShared")

    OnNewIntent { intent ->
      handleIncomingAudioIntent(intent)
    }

    OnActivityResult { _, payload ->
      when (payload.requestCode) {
        REQ_PICK_FOLDER -> handleFolderPickResult(payload.resultCode, payload.data)
        REQ_PICK_AUDIO -> handleAudioPickResult(payload.resultCode, payload.data)
      }
    }

    OnDestroy {
      pendingFolderPromise?.reject("ERR_DESTROYED", "Module destroyed before folder selection finished.", null)
      pendingFolderPromise = null
      pendingAudioPromise?.reject("ERR_DESTROYED", "Module destroyed before audio selection finished.", null)
      pendingAudioPromise = null
    }

    AsyncFunction("pickRecordingFolder") { initialRelativePath: String?, promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null) {
        promise.reject("ERR_NO_ACTIVITY", "Open Vaani before selecting a recording folder.", null)
        return@AsyncFunction
      }
      pendingFolderPromise?.reject("ERR_CANCELLED", "Another folder selection was started.", null)
      pendingFolderPromise = promise

      val intent = Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
        addFlags(
          Intent.FLAG_GRANT_READ_URI_PERMISSION or
            Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION or
            Intent.FLAG_GRANT_PREFIX_URI_PERMISSION
        )
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !initialRelativePath.isNullOrBlank()) {
          val clean = initialRelativePath.trim().trim('/')
          val hintUri = DocumentsContract.buildDocumentUri(
            "com.android.externalstorage.documents",
            "primary:$clean"
          )
          putExtra(DocumentsContract.EXTRA_INITIAL_URI, hintUri)
        }
      }
      try {
        activity.startActivityForResult(intent, REQ_PICK_FOLDER)
      } catch (err: Exception) {
        pendingFolderPromise = null
        promise.reject("ERR_PICKER_FAILED", err.localizedMessage ?: "Cannot open Android folder picker.", err)
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("pickAudioFile") { promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null) {
        promise.reject("ERR_NO_ACTIVITY", "Open Vaani before selecting an audio file.", null)
        return@AsyncFunction
      }
      pendingAudioPromise?.reject("ERR_CANCELLED", "Another audio selection was started.", null)
      pendingAudioPromise = promise

      val intent = Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
        addCategory(Intent.CATEGORY_OPENABLE)
        type = "audio/*"
        putExtra(
          Intent.EXTRA_MIME_TYPES,
          arrayOf(
            "audio/*",
            "audio/mp4",
            "audio/mpeg",
            "audio/amr",
            "audio/amr-wb",
            "audio/3gpp",
            "audio/aac",
            "audio/wav",
            "audio/ogg",
            "video/3gpp"
          )
        )
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
      }
      try {
        activity.startActivityForResult(intent, REQ_PICK_AUDIO)
      } catch (err: Exception) {
        pendingAudioPromise = null
        promise.reject("ERR_PICKER_FAILED", err.localizedMessage ?: "Cannot open audio picker.", err)
      }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("checkFolderAccess") { treeUriStr: String, promise: Promise ->
      ioExecutor.execute {
        try {
          val context = ctx()
          val uri = Uri.parse(treeUriStr)
          val hasPersisted = context.contentResolver.persistedUriPermissions.any { perm ->
            perm.uri == uri && perm.isReadPermission
          }
          if (!hasPersisted) {
            promise.resolve(mapOf("accessible" to false, "reason" to "Folder permission expired or not granted"))
            return@execute
          }
          val docId = DocumentsContract.getTreeDocumentId(uri)
          val docUri = DocumentsContract.buildDocumentUriUsingTree(uri, docId)
          var readable = false
          var displayName = friendlyTreeName(uri)
          context.contentResolver.query(
            docUri,
            arrayOf(DocumentsContract.Document.COLUMN_DISPLAY_NAME),
            null,
            null,
            null
          )?.use { cursor ->
            if (cursor.moveToFirst()) {
              readable = true
              val nameIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
              if (nameIdx >= 0) {
                val n = cursor.getString(nameIdx)
                if (!n.isNullOrBlank()) displayName = n
              }
            }
          }
          promise.resolve(
            mapOf(
              "accessible" to readable,
              "displayName" to displayName,
              "reason" to if (readable) null else "Folder is no longer readable"
            )
          )
        } catch (err: Exception) {
          promise.resolve(mapOf("accessible" to false, "reason" to (err.localizedMessage ?: "Folder unavailable")))
        }
      }
    }

    AsyncFunction("scanRecordingFolder") { treeUriStr: String, minModifiedMs: Double, maxResults: Int, includeDurations: Boolean, promise: Promise ->
      ioExecutor.execute {
        try {
          val context = ctx()
          val treeUri = Uri.parse(treeUriStr)
          val minTs = minModifiedMs.toLong().coerceAtLeast(0L)
          val limit = maxResults.coerceIn(1, 150)
          val rootDocId = DocumentsContract.getTreeDocumentId(treeUri)
          val rootLabel = friendlyTreeName(treeUri)

          val found = ArrayList<MutableMap<String, Any?>>()
          val subfolders = ArrayList<Pair<String, String>>()

          scanSingleFolder(context, treeUri, rootDocId, rootLabel, minTs, found, subfolders)

          // Scan up to 1 level of subfolders (prioritizing call-recording folders first)
          // so selecting a parent folder like /Music/Recordings or /Recordings still works seamlessly.
          subfolders.sortBy { (_, folderName) ->
            if (PRIORITY_SUBFOLDERS.contains(folderName.lowercase(Locale.US))) 0 else 1
          }
          var scannedSubs = 0
          for ((subDocId, subName) in subfolders) {
            if (scannedSubs >= 10) break
            scannedSubs++
            scanSingleFolder(context, treeUri, subDocId, subName, minTs, found, null)
          }

          found.sortByDescending { (it["lastModified"] as? Long) ?: 0L }
          val trimmed = if (found.size > limit) found.subList(0, limit) else found

          if (includeDurations) {
            var probed = 0
            for (item in trimmed) {
              if (probed >= 25) break
              val uriStr = item["uri"] as? String ?: continue
              val durationMs = extractDurationMs(context, Uri.parse(uriStr))
              if (durationMs != null && durationMs >= 0L) {
                item["durationMs"] = durationMs.toDouble()
              }
              probed++
            }
          }

          // Convert Long fields to Double for JS bridge safety
          val result = trimmed.map { row ->
            mapOf(
              "uri" to row["uri"],
              "name" to row["name"],
              "size" to ((row["size"] as? Long)?.toDouble() ?: 0.0),
              "lastModified" to ((row["lastModified"] as? Long)?.toDouble() ?: 0.0),
              "mimeType" to row["mimeType"],
              "folderName" to row["folderName"],
              "durationMs" to row["durationMs"]
            )
          }
          promise.resolve(result)
        } catch (err: SecurityException) {
          promise.reject("ERR_FOLDER_PERMISSION", "Recording folder permission was revoked. Re-select the folder.", err)
        } catch (err: Exception) {
          Log.w(TAG, "Folder scan failed", err)
          promise.reject("ERR_SCAN_FAILED", err.localizedMessage ?: "Failed to scan recording folder.", err)
        }
      }
    }

    AsyncFunction("stageRecordingFile") { contentUriStr: String, targetBaseName: String?, promise: Promise ->
      ioExecutor.execute {
        var stagedFile: File? = null
        try {
          val context = ctx()
          val uri = Uri.parse(contentUriStr)
          var meta = querySingleDocumentMeta(context, uri)
          val now = System.currentTimeMillis()
          // If the OEM recorder just wrote this file, confirm size is stable before copying.
          if (meta.lastModified > 0L && now - meta.lastModified < 5000L) {
            Thread.sleep(400L)
            val meta2 = querySingleDocumentMeta(context, uri)
            if (meta2.size != meta.size) {
              Thread.sleep(700L)
              meta = querySingleDocumentMeta(context, uri)
            } else {
              meta = meta2
            }
          }

          val ext = extractSafeExtension(meta.name, meta.mimeType)
          if (ext == null) {
            promise.reject("ERR_UNSUPPORTED_FORMAT", "Unsupported audio file format: ${meta.name}", null)
            return@execute
          }

          val dir = File(context.noBackupFilesDir, "call-recordings")
          if (!dir.isDirectory && !dir.mkdirs()) {
            error("Cannot create private call-recordings staging directory.")
          }
          val cleanPrefix = (targetBaseName ?: "sync")
            .replace(Regex("[^a-zA-Z0-9_-]"), "_")
            .take(40)
            .ifBlank { "sync" }
          val outFile = File(dir, "${cleanPrefix}_${System.currentTimeMillis()}_${UUID.randomUUID().toString().take(8)}.$ext")
          stagedFile = outFile

          val digest = MessageDigest.getInstance("SHA-256")
          var totalBytes = 0L
          val input = context.contentResolver.openInputStream(uri)
            ?: error("Unable to read selected recording file.")
          input.use { stream ->
            FileOutputStream(outFile).use { fos ->
              val buffer = ByteArray(32 * 1024)
              while (true) {
                val read = stream.read(buffer)
                if (read <= 0) break
                totalBytes += read
                if (totalBytes > MAX_FILE_BYTES) {
                  error("Recording exceeds the 30 MB upload limit.")
                }
                digest.update(buffer, 0, read)
                fos.write(buffer, 0, read)
              }
              fos.flush()
            }
          }

          if (totalBytes < 12L) {
            outFile.delete()
            error("Recording file is empty or incomplete.")
          }

          val sha256 = digest.digest().joinToString("") { "%02x".format(it) }
          val durationMs = extractDurationMsFromFile(outFile.absolutePath)
          val mime = inferMimeType(ext, meta.mimeType)

          promise.resolve(
            mapOf(
              "localPath" to outFile.absolutePath,
              "fileName" to outFile.name,
              "originalName" to meta.name,
              "size" to totalBytes.toDouble(),
              "sha256" to sha256,
              "durationMs" to durationMs?.toDouble(),
              "mimeType" to mime
            )
          )
        } catch (err: Exception) {
          stagedFile?.let { f -> if (f.exists()) f.delete() }
          Log.w(TAG, "Staging recording failed", err)
          promise.reject("ERR_STAGE_FAILED", err.localizedMessage ?: "Failed to prepare recording for upload.", err)
        }
      }
    }

    AsyncFunction("getDeviceRecordingProfile") { promise: Promise ->
      ioExecutor.execute {
        try {
          val context = ctx()
          val manufacturer = (Build.MANUFACTURER ?: "").trim()
          val brand = (Build.BRAND ?: "").trim()
          val model = (Build.MODEL ?: "").trim()
          val brandLower = "$manufacturer $brand".lowercase(Locale.US)

          val defaultDialer = try {
            context.getSystemService(TelecomManager::class.java)?.defaultDialerPackage ?: ""
          } catch (_: Exception) { "" }

          val hasOplusRecorder = isPackageInstalled(context, "com.oplus.callrecorder")
          val hasODialer = isPackageInstalled(context, "com.oplus.dialer")
          val hasSamsungDialer = isPackageInstalled(context, "com.samsung.android.dialer")
          val hasGoogleDialer = isPackageInstalled(context, "com.google.android.dialer")
          val hasMiuiRecorder = isPackageInstalled(context, "com.miui.soundrecorder") ||
            isPackageInstalled(context, "com.android.soundrecorder")
          val hasVivoDialer = isPackageInstalled(context, "com.vivo.dialer")

          val brandFamily = when {
            brandLower.contains("samsung") -> "samsung"
            brandLower.contains("realme") || brandLower.contains("oppo") || brandLower.contains("oneplus") -> "oplus"
            brandLower.contains("xiaomi") || brandLower.contains("redmi") || brandLower.contains("poco") -> "xiaomi"
            brandLower.contains("vivo") || brandLower.contains("iqoo") -> "vivo"
            else -> "other"
          }

          val suggestedPaths = when (brandFamily) {
            "samsung" -> listOf("Recordings/Call", "Call", "Recordings")
            "oplus" -> listOf("Music/Recordings/Call Recordings", "Recordings/Call Recordings", "Music/Recordings")
            "xiaomi" -> listOf("MIUI/sound_recorder/call_rec", "Recordings/Call", "Recordings")
            "vivo" -> listOf("Record/Call", "Recordings/Call", "Recordings")
            else -> listOf("Recordings/Call", "Music/Recordings/Call Recordings", "Recordings")
          }

          promise.resolve(
            mapOf(
              "manufacturer" to manufacturer,
              "brand" to brand,
              "model" to model,
              "androidVersion" to (Build.VERSION.RELEASE ?: ""),
              "sdkInt" to Build.VERSION.SDK_INT,
              "brandFamily" to brandFamily,
              "defaultDialerPackage" to defaultDialer,
              "hasOplusRecorder" to hasOplusRecorder,
              "hasODialer" to hasODialer,
              "hasSamsungDialer" to hasSamsungDialer,
              "hasGoogleDialer" to hasGoogleDialer,
              "hasMiuiRecorder" to hasMiuiRecorder,
              "hasVivoDialer" to hasVivoDialer,
              "suggestedRelativePaths" to suggestedPaths
            )
          )
        } catch (err: Exception) {
          promise.reject("ERR_PROFILE_FAILED", err.localizedMessage ?: "Failed to read device profile.", err)
        }
      }
    }

    AsyncFunction("getInitialSharedAudio") {
      val activity = appContext.currentActivity ?: return@AsyncFunction null
      val intent = activity.intent ?: return@AsyncFunction null
      extractSharedAudio(intent, checkConsumed = true)
    }

    AsyncFunction("clearSharedAudio") {
      val activity = appContext.currentActivity
      val intent = activity?.intent
      if (intent != null && intent.action == Intent.ACTION_SEND) {
        val mime = intent.type ?: ""
        if (mime.startsWith("audio/") || mime == "application/ogg" || mime == "video/3gpp") {
          val streamUri = getStreamUriFromIntent(intent)
          if (streamUri != null) consumedInitialAudioUri = streamUri.toString()
          intent.action = null
          intent.removeExtra(Intent.EXTRA_STREAM)
        }
      }
      true
    }

    AsyncFunction("openPlayStoreApp") { packageName: String ->
      val activity = appContext.currentActivity ?: error("Open Vaani first.")
      val marketIntent = Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=$packageName")).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      try {
        activity.startActivity(marketIntent)
      } catch (_: Exception) {
        val webIntent = Intent(
          Intent.ACTION_VIEW,
          Uri.parse("https://play.google.com/store/apps/details?id=$packageName")
        ).apply {
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        activity.startActivity(webIntent)
      }
      true
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("openDefaultDialerSettings") {
      val activity = appContext.currentActivity ?: error("Open Vaani first.")
      val intent = Intent(Settings.ACTION_MANAGE_DEFAULT_APPS_SETTINGS).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      try {
        activity.startActivity(intent)
      } catch (_: Exception) {
        val fallback = Intent(Settings.ACTION_SETTINGS).apply {
          addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
        }
        activity.startActivity(fallback)
      }
      true
    }.runOnQueue(Queues.MAIN)
  }

  private fun handleFolderPickResult(resultCode: Int, data: Intent?) {
    val promise = pendingFolderPromise ?: return
    pendingFolderPromise = null
    if (resultCode != Activity.RESULT_OK || data?.data == null) {
      promise.resolve(null)
      return
    }
    try {
      val treeUri = data.data!!
      val takeFlags = data.flags and (Intent.FLAG_GRANT_READ_URI_PERMISSION)
      ctx().contentResolver.takePersistableUriPermission(
        treeUri,
        if (takeFlags != 0) takeFlags else Intent.FLAG_GRANT_READ_URI_PERMISSION
      )
      promise.resolve(
        mapOf(
          "uri" to treeUri.toString(),
          "displayName" to friendlyTreeName(treeUri),
          "accessible" to true
        )
      )
    } catch (err: Exception) {
      promise.reject("ERR_PERSIST_PERMISSION", err.localizedMessage ?: "Could not save folder permission.", err)
    }
  }

  private fun handleAudioPickResult(resultCode: Int, data: Intent?) {
    val promise = pendingAudioPromise ?: return
    pendingAudioPromise = null
    if (resultCode != Activity.RESULT_OK || data?.data == null) {
      promise.resolve(null)
      return
    }
    val uri = data.data!!
    ioExecutor.execute {
      try {
        val context = ctx()
        val meta = querySingleDocumentMeta(context, uri)
        val durationMs = extractDurationMs(context, uri)
        promise.resolve(
          mapOf(
            "uri" to uri.toString(),
            "name" to meta.name,
            "size" to meta.size.toDouble(),
            "lastModified" to meta.lastModified.toDouble(),
            "mimeType" to meta.mimeType,
            "durationMs" to durationMs?.toDouble()
          )
        )
      } catch (err: Exception) {
        promise.reject("ERR_AUDIO_META", err.localizedMessage ?: "Could not inspect selected audio.", err)
      }
    }
  }

  private fun handleIncomingAudioIntent(intent: Intent?) {
    if (intent == null) return
    val shared = extractSharedAudio(intent, checkConsumed = false) ?: return
    appContext.currentActivity?.intent = intent
    consumedInitialAudioUri = null
    sendEvent("onAudioShared", shared)
  }

  private fun extractSharedAudio(intent: Intent, checkConsumed: Boolean): Map<String, Any?>? {
    if (intent.action != Intent.ACTION_SEND) return null
    val mime = (intent.type ?: "").lowercase(Locale.US)
    val isAudio = mime.startsWith("audio/") || mime == "application/ogg" || mime == "video/3gpp"
    if (!isAudio) return null
    val streamUri = getStreamUriFromIntent(intent) ?: return null
    val uriString = streamUri.toString()
    if (checkConsumed && uriString == consumedInitialAudioUri) return null
    val meta = try {
      querySingleDocumentMeta(ctx(), streamUri)
    } catch (_: Exception) {
      DocumentMeta("shared-recording.m4a", 0L, System.currentTimeMillis(), mime)
    }
    return mapOf(
      "uri" to uriString,
      "name" to meta.name,
      "size" to meta.size.toDouble(),
      "lastModified" to meta.lastModified.toDouble(),
      "mimeType" to (meta.mimeType.ifBlank { mime })
    )
  }

  private fun getStreamUriFromIntent(intent: Intent): Uri? {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
    } else {
      @Suppress("DEPRECATION")
      intent.getParcelableExtra(Intent.EXTRA_STREAM)
    }
  }

  private fun scanSingleFolder(
    context: Context,
    treeUri: Uri,
    parentDocId: String,
    folderLabel: String,
    minTs: Long,
    outFiles: MutableList<MutableMap<String, Any?>>,
    outSubfolders: MutableList<Pair<String, String>>?
  ) {
    val childrenUri = DocumentsContract.buildChildDocumentsUriUsingTree(treeUri, parentDocId)
    val projection = arrayOf(
      DocumentsContract.Document.COLUMN_DOCUMENT_ID,
      DocumentsContract.Document.COLUMN_DISPLAY_NAME,
      DocumentsContract.Document.COLUMN_MIME_TYPE,
      DocumentsContract.Document.COLUMN_SIZE,
      DocumentsContract.Document.COLUMN_LAST_MODIFIED
    )
    context.contentResolver.query(childrenUri, projection, null, null, null)?.use { cursor ->
      val idxId = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DOCUMENT_ID)
      val idxName = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_DISPLAY_NAME)
      val idxMime = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE)
      val idxSize = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_SIZE)
      val idxMod = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED)

      while (cursor.moveToNext()) {
        val docId = if (idxId >= 0) cursor.getString(idxId) else continue
        val name = (if (idxName >= 0) cursor.getString(idxName) else null) ?: continue
        val mime = (if (idxMime >= 0) cursor.getString(idxMime) else null) ?: ""
        val size = if (idxSize >= 0 && !cursor.isNull(idxSize)) cursor.getLong(idxSize) else 0L
        val lastMod = if (idxMod >= 0 && !cursor.isNull(idxMod)) cursor.getLong(idxMod) else 0L

        if (mime == DocumentsContract.Document.MIME_TYPE_DIR) {
          if (outSubfolders != null && !name.startsWith(".")) {
            outSubfolders.add(docId to name)
          }
          continue
        }

        if (size < MIN_FILE_BYTES || size > MAX_FILE_BYTES) continue
        if (minTs > 0L && lastMod > 0L && lastMod < minTs) continue

        val ext = extractSafeExtension(name, mime) ?: continue
        val docUri = DocumentsContract.buildDocumentUriUsingTree(treeUri, docId)
        outFiles.add(
          mutableMapOf(
            "uri" to docUri.toString(),
            "name" to name,
            "size" to size,
            "lastModified" to lastMod,
            "mimeType" to inferMimeType(ext, mime),
            "folderName" to folderLabel,
            "durationMs" to null
          )
        )
      }
    }
  }

  private data class DocumentMeta(
    val name: String,
    val size: Long,
    val lastModified: Long,
    val mimeType: String
  )

  private fun querySingleDocumentMeta(context: Context, uri: Uri): DocumentMeta {
    var name = uri.lastPathSegment?.substringAfterLast('/') ?: "recording.m4a"
    var size = 0L
    var lastModified = 0L
    var mime = context.contentResolver.getType(uri) ?: ""

    context.contentResolver.query(
      uri,
      arrayOf(
        OpenableColumns.DISPLAY_NAME,
        OpenableColumns.SIZE,
        DocumentsContract.Document.COLUMN_LAST_MODIFIED,
        DocumentsContract.Document.COLUMN_MIME_TYPE
      ),
      null,
      null,
      null
    )?.use { cursor ->
      if (cursor.moveToFirst()) {
        val nameIdx = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
        val sizeIdx = cursor.getColumnIndex(OpenableColumns.SIZE)
        val modIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_LAST_MODIFIED)
        val mimeIdx = cursor.getColumnIndex(DocumentsContract.Document.COLUMN_MIME_TYPE)
        if (nameIdx >= 0 && !cursor.isNull(nameIdx)) name = cursor.getString(nameIdx) ?: name
        if (sizeIdx >= 0 && !cursor.isNull(sizeIdx)) size = cursor.getLong(sizeIdx)
        if (modIdx >= 0 && !cursor.isNull(modIdx)) lastModified = cursor.getLong(modIdx)
        if (mimeIdx >= 0 && !cursor.isNull(mimeIdx)) {
          val m = cursor.getString(mimeIdx)
          if (!m.isNullOrBlank()) mime = m
        }
      }
    }
    return DocumentMeta(name, size, lastModified, mime)
  }

  private fun extractDurationMs(context: Context, uri: Uri): Long? {
    val retriever = MediaMetadataRetriever()
    return try {
      retriever.setDataSource(context, uri)
      retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()
    } catch (_: Exception) {
      null
    } finally {
      try { retriever.release() } catch (_: Exception) {}
    }
  }

  private fun extractDurationMsFromFile(path: String): Long? {
    val retriever = MediaMetadataRetriever()
    return try {
      retriever.setDataSource(path)
      retriever.extractMetadata(MediaMetadataRetriever.METADATA_KEY_DURATION)?.toLongOrNull()
    } catch (_: Exception) {
      null
    } finally {
      try { retriever.release() } catch (_: Exception) {}
    }
  }

  private fun extractSafeExtension(name: String, mime: String): String? {
    val dotExt = name.substringAfterLast('.', "").lowercase(Locale.US)
    if (dotExt in ALLOWED_EXTENSIONS) return dotExt
    return when (mime.lowercase(Locale.US)) {
      "audio/mp4", "audio/m4a", "audio/x-m4a" -> "m4a"
      "audio/mpeg", "audio/mp3" -> "mp3"
      "audio/amr" -> "amr"
      "audio/amr-wb" -> "awb"
      "audio/3gpp", "video/3gpp" -> "3gp"
      "audio/aac", "audio/x-aac" -> "aac"
      "audio/wav", "audio/x-wav" -> "wav"
      "audio/ogg", "application/ogg" -> "ogg"
      "audio/opus" -> "opus"
      "audio/webm" -> "webm"
      else -> null
    }
  }

  private fun inferMimeType(ext: String, existing: String): String {
    if (existing.startsWith("audio/")) return existing
    return when (ext) {
      "m4a", "mp4" -> "audio/mp4"
      "mp3" -> "audio/mpeg"
      "amr" -> "audio/amr"
      "awb" -> "audio/amr-wb"
      "3gp", "3gpp" -> "audio/3gpp"
      "aac" -> "audio/aac"
      "wav" -> "audio/wav"
      "ogg", "oga", "opus" -> "audio/ogg"
      "webm" -> "audio/webm"
      else -> "audio/mp4"
    }
  }

  private fun friendlyTreeName(uri: Uri): String {
    return try {
      val docId = DocumentsContract.getTreeDocumentId(uri)
      docId.substringAfter(':', docId).ifBlank { uri.lastPathSegment ?: "Selected Folder" }
    } catch (_: Exception) {
      uri.lastPathSegment ?: "Selected Folder"
    }
  }

  private fun isPackageInstalled(context: Context, packageName: String): Boolean {
    return try {
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        context.packageManager.getPackageInfo(packageName, android.content.pm.PackageManager.PackageInfoFlags.of(0))
      } else {
        @Suppress("DEPRECATION")
        context.packageManager.getPackageInfo(packageName, 0)
      }
      true
    } catch (_: Exception) {
      false
    }
  }
}
