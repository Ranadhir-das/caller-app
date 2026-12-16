package expo.modules.quizproctor

import android.os.Handler
import android.os.Looper
import android.view.WindowManager
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class QuizProctorModule : Module() {
  private val mainHandler = Handler(Looper.getMainLooper())

  override fun definition() = ModuleDefinition {
    Name("QuizProctor")

    Events("onProctorStatus", "onProctorViolation", "onProctorEvidence", "onProctorError")

    OnCreate {
      QuizProctorCameraView.moduleEventCallback = { eventName, payload ->
        try {
          sendEvent(eventName, payload)
        } catch (_: Exception) {
        }
      }
    }

    OnDestroy {
      QuizProctorCameraView.moduleEventCallback = null
    }

    AsyncFunction("setSecureFlag") { enabled: Boolean ->
      mainHandler.post {
        try {
          val window = appContext.currentActivity?.window ?: return@post
          if (enabled) {
            window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
          } else {
            window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
          }
        } catch (_: Exception) {
        }
      }
      true
    }

    AsyncFunction("captureLatestSnapshot") {
      QuizProctorCameraView.latestSnapshotBase64 ?: ""
    }

    View(QuizProctorCameraView::class) {
      Events("onStatusChange", "onViolation", "onEvidenceSnapshot", "onCameraError")

      Prop("active") { view: QuizProctorCameraView, active: Boolean ->
        view.setMonitoringActive(active)
      }

      Prop("retryNonce") { view: QuizProctorCameraView, nonce: Int ->
        if (nonce > 0) {
          view.restartCamera()
        }
      }
    }
  }
}
