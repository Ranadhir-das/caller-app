package expo.modules.quizproctor

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.Matrix
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.util.Log
import android.util.Size
import android.view.ViewGroup
import androidx.annotation.OptIn
import androidx.camera.core.CameraSelector
import androidx.camera.core.ExperimentalGetImage
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.core.resolutionselector.ResolutionSelector
import androidx.camera.core.resolutionselector.ResolutionStrategy
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.core.content.ContextCompat
import androidx.lifecycle.LifecycleOwner
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.face.FaceDetection
import com.google.mlkit.vision.face.FaceDetector
import com.google.mlkit.vision.face.FaceDetectorOptions
import expo.modules.kotlin.AppContext
import expo.modules.kotlin.viewevent.EventDispatcher
import expo.modules.kotlin.views.ExpoView
import java.io.ByteArrayOutputStream
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.math.abs
import kotlin.math.sqrt

class QuizProctorCameraView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  companion object {
    private const val TAG = "QuizProctorCam"

    @Volatile
    var latestSnapshotBase64: String? = null

    @Volatile
    var moduleEventCallback: ((eventName: String, payload: Map<String, Any>) -> Unit)? = null
  }

  /**
   * CRITICAL FOR REACT NATIVE FABRIC + CAMERAX PreviewView:
   * ExpoView defaults `shouldUseAndroidLayout` to false, which causes React Native to ignore
   * PreviewView's internal `requestLayout()` calls when its TextureView attaches. Without this,
   * the TextureView remains 0x0 px (blank black box) and CameraX stalls waiting for a Surface.
   */
  override val shouldUseAndroidLayout: Boolean = true

  private val onStatusChange by EventDispatcher()
  private val onViolation by EventDispatcher()
  private val onEvidenceSnapshot by EventDispatcher()
  private val onCameraError by EventDispatcher()

  private val previewView: PreviewView = PreviewView(context).apply {
    // COMPATIBLE (TextureView) clips cleanly inside rounded React Native Fabric views
    implementationMode = PreviewView.ImplementationMode.COMPATIBLE
    scaleType = PreviewView.ScaleType.FILL_CENTER
    layoutParams = LayoutParams(
      ViewGroup.LayoutParams.MATCH_PARENT,
      ViewGroup.LayoutParams.MATCH_PARENT
    )
  }

  private val mainHandler = Handler(Looper.getMainLooper())
  private var analyzerExecutor: ExecutorService = Executors.newSingleThreadExecutor()
  private val isProcessingFrame = AtomicBoolean(false)
  private var cameraProvider: ProcessCameraProvider? = null
  private var detector: FaceDetector? = null
  private var isActive = false
  private var isCameraBound = false
  private var isBinding = false
  private var retryCount = 0

  // Temporal debouncing to avoid false positives from brief blinks while catching real violations fast
  private var lastAnalyzeMs: Long = 0L
  private var lastStatusEmitMs: Long = 0L
  private var lastViolationEmitMs: Long = 0L
  private var lastEvidenceEmitMs: Long = 0L
  private var lastEmittedStatus: String = ""
  private var currentAnomalyType: String? = null
  private var anomalyStartedMs: Long = 0L
  private var mlKitErrorReported = false

  // Previous face pose & position tracking for face-movement anti-cheat snapshots
  private var hasPrevFace = false
  private var prevYaw: Float = 0f
  private var prevPitch: Float = 0f
  private var prevCenterX: Float = 0.5f
  private var prevCenterY: Float = 0.5f

  init {
    addView(previewView)
    initDetector()
  }

  private fun initDetector() {
    if (detector != null) return
    val options = FaceDetectorOptions.Builder()
      .setPerformanceMode(FaceDetectorOptions.PERFORMANCE_MODE_FAST)
      .setLandmarkMode(FaceDetectorOptions.LANDMARK_MODE_NONE)
      .setClassificationMode(FaceDetectorOptions.CLASSIFICATION_MODE_NONE)
      .setMinFaceSize(0.12f)
      .build()
    detector = FaceDetection.getClient(options)
  }

  override fun onLayout(changed: Boolean, l: Int, t: Int, r: Int, b: Int) {
    super.onLayout(changed, l, t, r, b)
    val w = r - l
    val h = b - t
    if (w > 0 && h > 0) {
      previewView.measure(
        MeasureSpec.makeMeasureSpec(w, MeasureSpec.EXACTLY),
        MeasureSpec.makeMeasureSpec(h, MeasureSpec.EXACTLY)
      )
      previewView.layout(0, 0, w, h)
    }
  }

  fun setMonitoringActive(active: Boolean) {
    if (isActive == active) return
    isActive = active
    retryCount = 0
    mainHandler.post {
      if (isActive) {
        startCamera()
      } else {
        stopCamera()
      }
    }
  }

  fun restartCamera() {
    mainHandler.post {
      stopCamera()
      retryCount = 0
      if (isActive) {
        startCamera()
      }
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    if (analyzerExecutor.isShutdown) {
      analyzerExecutor = Executors.newSingleThreadExecutor()
    }
    initDetector()
    if (isActive && !isCameraBound && !isBinding) {
      mainHandler.postDelayed({ startCamera() }, 120L)
    }
  }

  override fun onDetachedFromWindow() {
    super.onDetachedFromWindow()
    stopCamera()
    try {
      detector?.close()
    } catch (_: Exception) {
    }
    detector = null
    try {
      analyzerExecutor.shutdown()
    } catch (_: Exception) {
    }
  }

  private fun emitStatus(payload: Map<String, Any>) {
    mainHandler.post {
      try {
        onStatusChange(payload)
      } catch (e: Exception) {
        Log.w(TAG, "View onStatusChange failed: ${e.message}")
      }
      try {
        moduleEventCallback?.invoke("onProctorStatus", payload)
      } catch (_: Exception) {
      }
    }
  }

  private fun emitViolation(payload: Map<String, Any>) {
    mainHandler.post {
      try {
        onViolation(payload)
      } catch (e: Exception) {
        Log.w(TAG, "View onViolation failed: ${e.message}")
      }
      try {
        moduleEventCallback?.invoke("onProctorViolation", payload)
      } catch (_: Exception) {
      }
    }
  }

  private fun emitEvidenceSnapshot(payload: Map<String, Any>) {
    mainHandler.post {
      try {
        onEvidenceSnapshot(payload)
      } catch (e: Exception) {
        Log.w(TAG, "View onEvidenceSnapshot failed: ${e.message}")
      }
      try {
        moduleEventCallback?.invoke("onProctorEvidence", payload)
      } catch (_: Exception) {
      }
    }
  }

  private fun emitCameraError(code: String, message: String) {
    Log.e(TAG, "Camera error [$code]: $message")
    val payload = mapOf("code" to code, "message" to message)
    mainHandler.post {
      try {
        onCameraError(payload)
      } catch (_: Exception) {
      }
      try {
        moduleEventCallback?.invoke("onProctorError", payload)
      } catch (_: Exception) {
      }
    }
  }

  private fun startCamera() {
    if (!isActive || isCameraBound || isBinding) return

    val appCtx = context.applicationContext ?: context
    val granted = ContextCompat.checkSelfPermission(appCtx, Manifest.permission.CAMERA) ==
      PackageManager.PERMISSION_GRANTED
    if (!granted) {
      emitCameraError("PERMISSION_DENIED", "Camera permission is required for AI proctoring.")
      return
    }

    val lifecycleOwner = (appContext.currentActivity as? LifecycleOwner)
    if (lifecycleOwner == null) {
      if (retryCount < 3) {
        retryCount++
        mainHandler.postDelayed({ startCamera() }, 350L)
      } else {
        emitCameraError("NO_LIFECYCLE", "Activity lifecycle unavailable.")
      }
      return
    }

    if (analyzerExecutor.isShutdown) {
      analyzerExecutor = Executors.newSingleThreadExecutor()
    }
    initDetector()

    // Ensure PreviewView has non-zero bounds laid out before binding SurfaceProvider
    if (width > 0 && height > 0) {
      measureAndLayout()
    }

    isBinding = true
    val providerFuture = ProcessCameraProvider.getInstance(appCtx)
    providerFuture.addListener({
      try {
        if (!isActive) {
          isBinding = false
          return@addListener
        }
        val provider = providerFuture.get()
        cameraProvider = provider

        val selector = when {
          provider.hasCamera(CameraSelector.DEFAULT_FRONT_CAMERA) -> CameraSelector.DEFAULT_FRONT_CAMERA
          provider.hasCamera(CameraSelector.DEFAULT_BACK_CAMERA) -> CameraSelector.DEFAULT_BACK_CAMERA
          else -> {
            isBinding = false
            emitCameraError("NO_CAMERA", "No camera available on this device.")
            return@addListener
          }
        }

        val preview = Preview.Builder().build().also {
          it.surfaceProvider = previewView.surfaceProvider
        }

        val resolutionSelector = ResolutionSelector.Builder()
          .setResolutionStrategy(
            ResolutionStrategy(
              Size(640, 480),
              ResolutionStrategy.FALLBACK_RULE_CLOSEST_HIGHER_THEN_LOWER
            )
          )
          .build()

        val analysis = ImageAnalysis.Builder()
          .setResolutionSelector(resolutionSelector)
          .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
          .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_YUV_420_888)
          .build()

        analysis.setAnalyzer(analyzerExecutor) { imageProxy ->
          analyzeFrame(imageProxy)
        }

        provider.unbindAll()
        provider.bindToLifecycle(lifecycleOwner, selector, preview, analysis)

        isCameraBound = true
        isBinding = false
        mlKitErrorReported = false

        // Force Android layout pass so PreviewView's newly created TextureView immediately gets exact bounds
        post { measureAndLayout() }
        postDelayed({ measureAndLayout() }, 250L)

        Log.i(TAG, "CameraX Preview + ML Kit ImageAnalysis bound successfully")
      } catch (e: Exception) {
        isCameraBound = false
        isBinding = false
        emitCameraError("CAMERA_BIND_FAILED", e.message ?: "Unable to start front camera.")
      }
    }, ContextCompat.getMainExecutor(appCtx))
  }

  private fun stopCamera() {
    isCameraBound = false
    isBinding = false
    currentAnomalyType = null
    anomalyStartedMs = 0L
    lastEmittedStatus = ""
    try {
      cameraProvider?.unbindAll()
    } catch (_: Exception) {
    }
  }

  @OptIn(ExperimentalGetImage::class)
  private fun analyzeFrame(imageProxy: ImageProxy) {
    val now = System.currentTimeMillis()
    if (!isActive || (now - lastAnalyzeMs) < 600L || !isProcessingFrame.compareAndSet(false, true)) {
      imageProxy.close()
      return
    }
    lastAnalyzeMs = now

    val mediaImage = imageProxy.image
    val faceDetector = detector
    if (mediaImage == null || faceDetector == null) {
      isProcessingFrame.set(false)
      imageProxy.close()
      return
    }

    val (brightness, contrast) = computeLuminanceStats(imageProxy)
    val jpegBytes = imageProxyToCompressedJpeg(imageProxy)
    if (jpegBytes != null) {
      latestSnapshotBase64 = Base64.encodeToString(jpegBytes, Base64.NO_WRAP)
    }

    val inputImage = try {
      InputImage.fromMediaImage(mediaImage, imageProxy.imageInfo.rotationDegrees)
    } catch (e: Exception) {
      isProcessingFrame.set(false)
      imageProxy.close()
      emitCameraError("INPUT_IMAGE_ERROR", e.message ?: "Failed to read camera frame.")
      return
    }

    val frameWidth = maxOf(1, imageProxy.width)
    val frameHeight = maxOf(1, imageProxy.height)

    faceDetector.process(inputImage)
      .addOnSuccessListener { faces ->
        val count = faces.size
        var yaw = 0f
        var pitch = 0f
        var centerX = 0.5f
        var centerY = 0.5f
        if (count >= 1) {
          val primary = faces[0]
          yaw = primary.headEulerAngleY
          pitch = primary.headEulerAngleX
          val box = primary.boundingBox
          centerX = (box.exactCenterX() / frameWidth.toFloat()).coerceIn(0f, 1f)
          centerY = (box.exactCenterY() / frameHeight.toFloat()).coerceIn(0f, 1f)
        }

        val frameStatus: String
        val detailMsg: String
        val requiredHoldMs: Long

        when {
          brightness < 28.0 || (contrast < 10.0 && brightness < 75.0) -> {
            frameStatus = "CAMERA_COVERED"
            detailMsg = "Front camera appears blocked or too dark (brightness=${brightness.toInt()}, contrast=${contrast.toInt()})"
            requiredHoldMs = 1800L
          }
          count == 0 -> {
            frameStatus = "NO_FACE"
            detailMsg = "Employee face not visible in front camera"
            requiredHoldMs = 2000L
          }
          count >= 2 -> {
            frameStatus = "MULTIPLE_FACES"
            detailMsg = "$count faces detected in camera frame"
            requiredHoldMs = 1400L
          }
          abs(yaw) > 22f || pitch < -18f || pitch > 22f -> {
            frameStatus = "LOOKING_AWAY"
            detailMsg = "Head turned away from screen (yaw=${yaw.toInt()}°, pitch=${pitch.toInt()}°)"
            requiredHoldMs = 2000L
          }
          else -> {
            frameStatus = "OK"
            detailMsg = ""
            requiredHoldMs = 0L
          }
        }

        // Detect subtle/moderate face movement or gaze shift even before formal violation threshold
        var movementReason: String? = null
        if (count == 1 && frameStatus == "OK") {
          val deltaYaw = if (hasPrevFace) abs(yaw - prevYaw) else 0f
          val deltaPitch = if (hasPrevFace) abs(pitch - prevPitch) else 0f
          val deltaX = if (hasPrevFace) abs(centerX - prevCenterX) else 0f
          val deltaY = if (hasPrevFace) abs(centerY - prevCenterY) else 0f

          when {
            abs(yaw) >= 14f || abs(pitch) >= 14f -> {
              movementReason = "Head tilt / gaze shift detected (yaw=${yaw.toInt()}°, pitch=${pitch.toInt()}°)"
            }
            deltaYaw >= 11f || deltaPitch >= 11f -> {
              movementReason = "Sudden head movement detected (Δyaw=${deltaYaw.toInt()}°, Δpitch=${deltaPitch.toInt()}°)"
            }
            deltaX >= 0.13f || deltaY >= 0.13f -> {
              movementReason = "Sudden face position shift in camera frame"
            }
          }
        }

        if (count >= 1) {
          hasPrevFace = true
          prevYaw = yaw
          prevPitch = pitch
          prevCenterX = centerX
          prevCenterY = centerY
        }

        val emitNow = System.currentTimeMillis()
        if (frameStatus != lastEmittedStatus || (emitNow - lastStatusEmitMs) >= 750L) {
          lastEmittedStatus = frameStatus
          lastStatusEmitMs = emitNow
          emitStatus(mapOf(
            "status" to frameStatus,
            "faceCount" to count,
            "yaw" to yaw.toDouble(),
            "pitch" to pitch.toDouble(),
            "brightness" to brightness
          ))
        }

        if (frameStatus == "OK") {
          currentAnomalyType = null
          anomalyStartedMs = 0L

          // Capture frequent anti-cheating evidence snapshot on face/gaze movement (every >= 3.0s)
          if (movementReason != null && (emitNow - lastEvidenceEmitMs) >= 3000L) {
            lastEvidenceEmitMs = emitNow
            val snap = jpegBytes?.let { Base64.encodeToString(it, Base64.NO_WRAP) } ?: (latestSnapshotBase64 ?: "")
            if (snap.isNotEmpty()) {
              emitEvidenceSnapshot(mapOf(
                "eventType" to "FACE_MOVEMENT",
                "faceCount" to count,
                "yaw" to yaw.toDouble(),
                "pitch" to pitch.toDouble(),
                "details" to movementReason,
                "snapshotBase64" to snap
              ))
            }
          }
        } else {
          if (currentAnomalyType != frameStatus) {
            currentAnomalyType = frameStatus
            anomalyStartedMs = emitNow
          }

          val heldMs = emitNow - anomalyStartedMs
          val firedFormalViolation =
            heldMs >= requiredHoldMs && (emitNow - lastViolationEmitMs) >= 5000L

          if (firedFormalViolation) {
            lastViolationEmitMs = emitNow
            lastEvidenceEmitMs = emitNow
            currentAnomalyType = null
            anomalyStartedMs = 0L
            val snap = jpegBytes?.let { Base64.encodeToString(it, Base64.NO_WRAP) } ?: (latestSnapshotBase64 ?: "")
            emitViolation(mapOf(
              "eventType" to frameStatus,
              "faceCount" to count,
              "yaw" to yaw.toDouble(),
              "pitch" to pitch.toDouble(),
              "details" to detailMsg,
              "snapshotBase64" to snap
            ))
          } else if (heldMs >= 500L && (emitNow - lastEvidenceEmitMs) >= 3000L) {
            // Take extra anti-cheat burst snapshots whenever face is NOT OK (every 3s, without double-counting warnings)
            lastEvidenceEmitMs = emitNow
            val snap = jpegBytes?.let { Base64.encodeToString(it, Base64.NO_WRAP) } ?: (latestSnapshotBase64 ?: "")
            if (snap.isNotEmpty()) {
              emitEvidenceSnapshot(mapOf(
                "eventType" to "FACE_MOVEMENT",
                "faceCount" to count,
                "yaw" to yaw.toDouble(),
                "pitch" to pitch.toDouble(),
                "details" to "$detailMsg (evidence snapshot)",
                "snapshotBase64" to snap
              ))
            }
          }
        }
      }
      .addOnFailureListener { exc ->
        Log.e(TAG, "ML Kit face detection failed", exc)
        if (!mlKitErrorReported) {
          mlKitErrorReported = true
          emitCameraError("MLKIT_ERROR", exc.message ?: "AI face detector failed on frame.")
        }
      }
      .addOnCompleteListener {
        isProcessingFrame.set(false)
        imageProxy.close()
      }
  }

  private fun computeLuminanceStats(imageProxy: ImageProxy): Pair<Double, Double> {
    return try {
      val plane = imageProxy.planes[0]
      val buf = plane.buffer.duplicate()
      buf.rewind()
      val total = buf.remaining()
      if (total <= 0) return Pair(128.0, 40.0)
      val step = maxOf(1, total / 800)
      var sum = 0.0
      var sumSq = 0.0
      var samples = 0
      var idx = 0
      while (idx < total) {
        val v = (buf.get(idx).toInt() and 0xFF).toDouble()
        sum += v
        sumSq += v * v
        samples++
        idx += step
      }
      if (samples <= 0) return Pair(128.0, 40.0)
      val mean = sum / samples
      val variance = maxOf(0.0, (sumSq / samples) - (mean * mean))
      Pair(mean, sqrt(variance))
    } catch (_: Exception) {
      Pair(128.0, 40.0)
    }
  }

  private fun imageProxyToCompressedJpeg(imageProxy: ImageProxy): ByteArray? {
    return try {
      // CameraX 1.4.2 built-in toBitmap() properly respects OEM rowStride & pixelStride
      var bmp = imageProxy.toBitmap()
      val rot = imageProxy.imageInfo.rotationDegrees
      val maxDim = 360f
      val scale = minOf(1f, maxDim / maxOf(bmp.width, bmp.height).toFloat())

      if (rot != 0 || scale < 1f) {
        val matrix = Matrix().apply {
          if (rot != 0) postRotate(rot.toFloat())
          if (scale < 1f) postScale(scale, scale)
        }
        val transformed = Bitmap.createBitmap(bmp, 0, 0, bmp.width, bmp.height, matrix, true)
        if (transformed !== bmp) {
          bmp.recycle()
          bmp = transformed
        }
      }

      val out = ByteArrayOutputStream()
      bmp.compress(Bitmap.CompressFormat.JPEG, 68, out)
      bmp.recycle()
      out.toByteArray()
    } catch (_: Exception) {
      null
    }
  }
}
