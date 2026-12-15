package expo.modules.quizproctor

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageFormat
import android.graphics.Matrix
import android.graphics.Rect
import android.graphics.YuvImage
import android.os.Handler
import android.os.Looper
import android.util.Base64
import android.util.Size
import android.view.ViewGroup
import androidx.annotation.OptIn
import androidx.camera.core.CameraSelector
import androidx.camera.core.ExperimentalGetImage
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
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
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.abs

class QuizProctorCameraView(context: Context, appContext: AppContext) : ExpoView(context, appContext) {
  companion object {
    @Volatile
    var latestSnapshotBase64: String? = null
  }

  private val onStatusChange by EventDispatcher()
  private val onViolation by EventDispatcher()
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
  private val analyzerExecutor: ExecutorService = Executors.newSingleThreadExecutor()
  private val isProcessingFrame = AtomicBoolean(false)
  private val latestJpegBytes = AtomicReference<ByteArray?>(null)
  private var cameraProvider: ProcessCameraProvider? = null
  private var detector: FaceDetector? = null
  private var isActive = false
  private var isCameraBound = false

  // Temporal debouncing to eliminate false positives from brief glances/blinks
  private var lastAnalyzeMs: Long = 0L
  private var lastStatusEmitMs: Long = 0L
  private var lastViolationEmitMs: Long = 0L
  private var currentAnomalyType: String? = null
  private var anomalyStartedMs: Long = 0L

  init {
    addView(previewView)
    val options = FaceDetectorOptions.Builder()
      .setPerformanceMode(FaceDetectorOptions.PERFORMANCE_MODE_FAST)
      .setLandmarkMode(FaceDetectorOptions.LANDMARK_MODE_NONE)
      .setClassificationMode(FaceDetectorOptions.CLASSIFICATION_MODE_NONE)
      .setMinFaceSize(0.14f)
      .build()
    detector = FaceDetection.getClient(options)
  }

  fun setMonitoringActive(active: Boolean) {
    if (isActive == active) return
    isActive = active
    mainHandler.post {
      if (isActive) {
        startCamera()
      } else {
        stopCamera()
      }
    }
  }

  override fun onAttachedToWindow() {
    super.onAttachedToWindow()
    if (isActive && !isCameraBound) {
      mainHandler.post { startCamera() }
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

  private fun startCamera() {
    if (!isActive || isCameraBound) return
    val granted = ContextCompat.checkSelfPermission(context, Manifest.permission.CAMERA) ==
      PackageManager.PERMISSION_GRANTED
    if (!granted) {
      onCameraError(mapOf("code" to "PERMISSION_DENIED", "message" to "Camera permission is required for AI proctoring."))
      return
    }

    val lifecycleOwner = (appContext.currentActivity as? LifecycleOwner)
    if (lifecycleOwner == null) {
      onCameraError(mapOf("code" to "NO_LIFECYCLE", "message" to "Activity lifecycle unavailable."))
      return
    }

    val providerFuture = ProcessCameraProvider.getInstance(context)
    providerFuture.addListener({
      try {
        if (!isActive) return@addListener
        val provider = providerFuture.get()
        cameraProvider = provider

        val preview = Preview.Builder().build().also {
          it.surfaceProvider = previewView.surfaceProvider
        }

        val analysis = ImageAnalysis.Builder()
          .setTargetResolution(Size(480, 360))
          .setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
          .build()

        analysis.setAnalyzer(analyzerExecutor) { imageProxy ->
          analyzeFrame(imageProxy)
        }

        val selector = if (provider.hasCamera(CameraSelector.DEFAULT_FRONT_CAMERA)) {
          CameraSelector.DEFAULT_FRONT_CAMERA
        } else {
          CameraSelector.DEFAULT_BACK_CAMERA
        }

        provider.unbindAll()
        provider.bindToLifecycle(lifecycleOwner, selector, preview, analysis)
        isCameraBound = true
        onStatusChange(mapOf(
          "status" to "INITIALIZING",
          "faceCount" to -1,
          "yaw" to 0.0,
          "pitch" to 0.0,
          "brightness" to 128.0
        ))
      } catch (e: Exception) {
        isCameraBound = false
        onCameraError(mapOf("code" to "CAMERA_BIND_FAILED", "message" to (e.message ?: "Unable to open camera.")))
      }
    }, ContextCompat.getMainExecutor(context))
  }

  private fun stopCamera() {
    isCameraBound = false
    currentAnomalyType = null
    anomalyStartedMs = 0L
    try {
      cameraProvider?.unbindAll()
    } catch (_: Exception) {
    }
  }

  @OptIn(ExperimentalGetImage::class)
  private fun analyzeFrame(imageProxy: ImageProxy) {
    val now = System.currentTimeMillis()
    if (!isActive || (now - lastAnalyzeMs) < 850L || !isProcessingFrame.compareAndSet(false, true)) {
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

    val brightness = computeAverageLuminance(imageProxy)
    val jpegBytes = imageProxyToCompressedJpeg(imageProxy)
    if (jpegBytes != null) {
      latestJpegBytes.set(jpegBytes)
      latestSnapshotBase64 = Base64.encodeToString(jpegBytes, Base64.NO_WRAP)
    }

    val inputImage = InputImage.fromMediaImage(mediaImage, imageProxy.imageInfo.rotationDegrees)
    faceDetector.process(inputImage)
      .addOnSuccessListener { faces ->
        val count = faces.size
        var yaw = 0f
        var pitch = 0f
        if (count == 1) {
          yaw = faces[0].headEulerAngleY
          pitch = faces[0].headEulerAngleX
        }

        val frameStatus: String
        val detailMsg: String
        val requiredHoldMs: Long

        when {
          brightness < 20.0 -> {
            frameStatus = "CAMERA_COVERED"
            detailMsg = "Front camera appears blocked or too dark (brightness ${brightness.toInt()})"
            requiredHoldMs = 2600L
          }
          count == 0 -> {
            frameStatus = "NO_FACE"
            detailMsg = "Employee face not visible in front camera"
            requiredHoldMs = 3000L
          }
          count >= 2 -> {
            frameStatus = "MULTIPLE_FACES"
            detailMsg = "$count faces detected in camera frame"
            requiredHoldMs = 1800L
          }
          abs(yaw) > 29f || pitch < -24f -> {
            frameStatus = "LOOKING_AWAY"
            detailMsg = "Head turned away from screen (yaw=${yaw.toInt()}°, pitch=${pitch.toInt()}°)"
            requiredHoldMs = 3000L
          }
          else -> {
            frameStatus = "OK"
            detailMsg = ""
            requiredHoldMs = 0L
          }
        }

        val emitNow = System.currentTimeMillis()
        if (emitNow - lastStatusEmitMs >= 900L) {
          lastStatusEmitMs = emitNow
          onStatusChange(mapOf(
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
        } else {
          if (currentAnomalyType != frameStatus) {
            currentAnomalyType = frameStatus
            anomalyStartedMs = emitNow
          } else if (
            (emitNow - anomalyStartedMs) >= requiredHoldMs &&
            (emitNow - lastViolationEmitMs) >= 10000L
          ) {
            lastViolationEmitMs = emitNow
            currentAnomalyType = null
            anomalyStartedMs = 0L
            val snap = jpegBytes?.let { Base64.encodeToString(it, Base64.NO_WRAP) } ?: (latestSnapshotBase64 ?: "")
            onViolation(mapOf(
              "eventType" to frameStatus,
              "faceCount" to count,
              "yaw" to yaw.toDouble(),
              "pitch" to pitch.toDouble(),
              "details" to detailMsg,
              "snapshotBase64" to snap
            ))
          }
        }
      }
      .addOnFailureListener {
        // Ignore transient ML Kit frame errors and continue analyzing next frame
      }
      .addOnCompleteListener {
        isProcessingFrame.set(false)
        imageProxy.close()
      }
  }

  private fun computeAverageLuminance(imageProxy: ImageProxy): Double {
    return try {
      val plane = imageProxy.planes[0]
      val buf = plane.buffer.duplicate()
      buf.rewind()
      val total = buf.remaining()
      if (total <= 0) return 128.0
      val step = maxOf(1, total / 800)
      var sum = 0L
      var samples = 0L
      var idx = 0
      while (idx < total) {
        sum += (buf.get(idx).toInt() and 0xFF)
        samples++
        idx += step
      }
      if (samples > 0) sum.toDouble() / samples.toDouble() else 128.0
    } catch (_: Exception) {
      128.0
    }
  }

  private fun imageProxyToCompressedJpeg(imageProxy: ImageProxy): ByteArray? {
    return try {
      val yBuffer = imageProxy.planes[0].buffer.duplicate()
      val uBuffer = imageProxy.planes[1].buffer.duplicate()
      val vBuffer = imageProxy.planes[2].buffer.duplicate()
      yBuffer.rewind()
      uBuffer.rewind()
      vBuffer.rewind()

      val ySize = yBuffer.remaining()
      val uSize = uBuffer.remaining()
      val vSize = vBuffer.remaining()
      val nv21 = ByteArray(ySize + uSize + vSize)

      yBuffer.get(nv21, 0, ySize)
      vBuffer.get(nv21, ySize, vSize)
      uBuffer.get(nv21, ySize + vSize, uSize)

      val yuvImage = YuvImage(nv21, ImageFormat.NV21, imageProxy.width, imageProxy.height, null)
      val rawOut = ByteArrayOutputStream()
      yuvImage.compressToJpeg(Rect(0, 0, imageProxy.width, imageProxy.height), 72, rawOut)
      val rawBytes = rawOut.toByteArray()

      var bmp = BitmapFactory.decodeByteArray(rawBytes, 0, rawBytes.size) ?: return rawBytes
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

      val finalOut = ByteArrayOutputStream()
      bmp.compress(Bitmap.CompressFormat.JPEG, 68, finalOut)
      bmp.recycle()
      finalOut.toByteArray()
    } catch (_: Exception) {
      null
    }
  }
}
