package expo.modules.callstate

import android.Manifest
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.CallLog
import android.telephony.PhoneStateListener
import android.telephony.TelephonyCallback
import android.telephony.TelephonyManager
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class CallstateModule : Module() {

  private var telephonyManager: TelephonyManager? = null
  @Suppress("DEPRECATION")
  private var phoneStateListener: PhoneStateListener? = null
  private var telephonyCallback: Any? = null

  // Native-side call attempt telemetry that survives JS background suspension on Android.
  @Volatile private var callLaunchedAtMs: Long = 0L
  @Volatile private var lastDialedNumber: String? = null
  @Volatile private var sawOffhookSinceLaunch: Boolean = false
  @Volatile private var offhookAtMs: Long = 0L
  @Volatile private var endedAtMs: Long = 0L

  private fun mapCallState(state: Int): String = when (state) {
    TelephonyManager.CALL_STATE_RINGING -> "RINGING"
    TelephonyManager.CALL_STATE_OFFHOOK -> "OFFHOOK"
    TelephonyManager.CALL_STATE_IDLE -> "IDLE"
    else -> "UNKNOWN"
  }

  private fun normalizeTailDigits(raw: String?): String {
    if (raw.isNullOrBlank()) return ""
    val digits = raw.filter { it.isDigit() }
    return if (digits.length > 10) digits.takeLast(10) else digits
  }

  private fun handleNativeCallState(state: Int, phoneNumber: String? = null) {
    val callState = mapCallState(state)
    android.util.Log.d("CALLSTATE", "Native call state: $callState")

    // Update native-side call attempt markers synchronously before emitting to JS.
    if (callLaunchedAtMs > 0L) {
      val now = System.currentTimeMillis()
      if (state == TelephonyManager.CALL_STATE_OFFHOOK) {
        sawOffhookSinceLaunch = true
        if (offhookAtMs == 0L) offhookAtMs = now
        endedAtMs = 0L
      } else if (state == TelephonyManager.CALL_STATE_IDLE && sawOffhookSinceLaunch) {
        if (endedAtMs == 0L) endedAtMs = now
      }
    }

    // Recording errors are contained in the service and cannot block call events.
    CallRecordingService.onCallState(state)

    val eventData = mutableMapOf<String, Any>("state" to callState)
    if (!phoneNumber.isNullOrEmpty()) {
      eventData["phoneNumber"] = phoneNumber
    }
    try {
      sendEvent("onCallStateChanged", eventData)
    } catch (err: Exception) {
      android.util.Log.w("CALLSTATE", "Could not dispatch JS call-state event: ${err.message}")
    }
  }

  private fun findRecentOutgoingCallInLog(context: Context, dialedPhone: String?, launchedAt: Long): Map<String, Any>? {
    if (launchedAt <= 0L) return null
    if (ContextCompat.checkSelfPermission(context, Manifest.permission.READ_CALL_LOG) != PackageManager.PERMISSION_GRANTED) {
      return null
    }
    val targetTail = normalizeTailDigits(dialedPhone)
    if (targetTail.length < 7) return null
    val minDate = launchedAt - 15_000L

    val projection = arrayOf(
      CallLog.Calls.NUMBER,
      CallLog.Calls.DATE,
      CallLog.Calls.DURATION,
      CallLog.Calls.TYPE
    )
    val selection = "${CallLog.Calls.TYPE} = ? AND ${CallLog.Calls.DATE} >= ?"
    val selectionArgs = arrayOf(CallLog.Calls.OUTGOING_TYPE.toString(), minDate.toString())

    try {
      context.contentResolver.query(
        CallLog.Calls.CONTENT_URI,
        projection,
        selection,
        selectionArgs,
        "${CallLog.Calls.DATE} DESC"
      )?.use { cursor ->
        val numIdx = cursor.getColumnIndex(CallLog.Calls.NUMBER)
        val dateIdx = cursor.getColumnIndex(CallLog.Calls.DATE)
        val durIdx = cursor.getColumnIndex(CallLog.Calls.DURATION)
        var scanned = 0
        while (cursor.moveToNext() && scanned < 8) {
          scanned++
          val loggedNum = if (numIdx >= 0) cursor.getString(numIdx) else null
          val loggedTail = normalizeTailDigits(loggedNum)
          if (loggedTail.isEmpty()) continue
          val matches = loggedTail == targetTail ||
            (loggedTail.length >= 7 && targetTail.length >= 7 &&
              (loggedTail.endsWith(targetTail) || targetTail.endsWith(loggedTail)))
          if (matches) {
            val startedMs = if (dateIdx >= 0) cursor.getLong(dateIdx) else launchedAt
            val durationSec = if (durIdx >= 0) cursor.getLong(durIdx).coerceAtLeast(0L) else 0L
            val endedMs = if (durationSec > 0L) startedMs + durationSec * 1000L else System.currentTimeMillis()
            return mapOf(
              "found" to true,
              "startedAtMs" to startedMs.toDouble(),
              "endedAtMs" to endedMs.toDouble(),
              "durationSeconds" to durationSec.toDouble()
            )
          }
        }
      }
    } catch (err: Exception) {
      android.util.Log.w("CALLSTATE", "CallLog outgoing lookup skipped: ${err.message}")
    }
    return null
  }

  private fun readCurrentCallStateInt(context: Context): Int {
    if (ContextCompat.checkSelfPermission(context, Manifest.permission.READ_PHONE_STATE) != PackageManager.PERMISSION_GRANTED) {
      throw SecurityException("READ_PHONE_STATE permission not granted")
    }
    val manager = context.getSystemService(TelephonyManager::class.java)
    @Suppress("DEPRECATION")
    return manager.callState
  }

  override fun definition() = ModuleDefinition {

    Name("Callstate")

    Events("onCallStateChanged")

    AsyncFunction("prepareRecording") { promise: Promise ->
      val context = appContext.reactContext
      if (context == null) promise.resolve(false)
      else CallRecordingService.prepare(context) { success -> promise.resolve(success) }
    }.runOnQueue(Queues.MAIN)

    AsyncFunction("startRecording") { CallRecordingService.start() }.runOnQueue(Queues.MAIN)
    AsyncFunction("stopRecording") { CallRecordingService.stop("JS stop/unmount") }.runOnQueue(Queues.MAIN)
    Function("setSpeakerphoneAssist") { enabled: Boolean -> CallRecordingService.setSpeakerphoneAssist(enabled) }
    Function("isRecording") { CallRecordingService.isRecording() }
    Function("getRecordingPath") { CallRecordingService.getRecordingPath() }
    Function("getRecordingWarning") { CallRecordingService.getRecordingWarning() }

    OnDestroy {
      CallRecordingService.cleanup("Native module destroyed")
      stopListening()
    }

    OnStartObserving {
      startListening()
    }

    OnStopObserving {
      CallRecordingService.cleanup("Call-state observer removed")
      stopListening()
    }

    Function("startMonitoring") {
      startListening()
    }

    Function("getCurrentState") {
      val context = appContext.reactContext
        ?: throw Exception("React context is not available")
      val state = readCurrentCallStateInt(context)
      CallRecordingService.onCallState(state)
      if (callLaunchedAtMs > 0L) {
        val now = System.currentTimeMillis()
        if (state == TelephonyManager.CALL_STATE_OFFHOOK) {
          sawOffhookSinceLaunch = true
          if (offhookAtMs == 0L) offhookAtMs = now
          endedAtMs = 0L
        } else if (state == TelephonyManager.CALL_STATE_IDLE && sawOffhookSinceLaunch && endedAtMs == 0L) {
          endedAtMs = now
        }
      }
      mapCallState(state)
    }

    Function("getCallAttemptSnapshot") {
      val context = appContext.reactContext
        ?: throw Exception("React context is not available")
      val stateInt = try {
        readCurrentCallStateInt(context)
      } catch (_: Exception) {
        TelephonyManager.CALL_STATE_IDLE
      }
      val stateStr = mapCallState(stateInt)
      if (callLaunchedAtMs > 0L) {
        val now = System.currentTimeMillis()
        if (stateInt == TelephonyManager.CALL_STATE_OFFHOOK) {
          sawOffhookSinceLaunch = true
          if (offhookAtMs == 0L) offhookAtMs = now
          endedAtMs = 0L
        } else if (stateInt == TelephonyManager.CALL_STATE_IDLE && sawOffhookSinceLaunch && endedAtMs == 0L) {
          endedAtMs = now
        }
      }

      val result = mutableMapOf<String, Any>(
        "currentState" to stateStr,
        "launchedAtMs" to callLaunchedAtMs.toDouble(),
        "sawOffhook" to sawOffhookSinceLaunch,
        "offhookAtMs" to offhookAtMs.toDouble(),
        "endedAtMs" to endedAtMs.toDouble()
      )
      if (stateInt == TelephonyManager.CALL_STATE_IDLE && callLaunchedAtMs > 0L) {
        val logMatch = findRecentOutgoingCallInLog(context, lastDialedNumber, callLaunchedAtMs)
        if (logMatch != null) {
          result["callLogMatch"] = logMatch
        }
      }
      result
    }

    Function("clearCallAttemptSnapshot") {
      callLaunchedAtMs = 0L
      lastDialedNumber = null
      sawOffhookSinceLaunch = false
      offhookAtMs = 0L
      endedAtMs = 0L
    }

    Function("startCall") { phoneNumber: String ->
      val context = appContext.reactContext
        ?: throw Exception("React context is not available")

      if (
        ContextCompat.checkSelfPermission(
          context,
          Manifest.permission.CALL_PHONE
        ) != PackageManager.PERMISSION_GRANTED
      ) {
        throw SecurityException(
          "CALL_PHONE permission not granted"
        )
      }

      android.util.Log.d("CALLSTATE", "Starting call: $phoneNumber")

      // Ensure listener is active before launching Phone app
      startListening()

      // Record native launch markers BEFORE launching ACTION_CALL
      callLaunchedAtMs = System.currentTimeMillis()
      lastDialedNumber = phoneNumber
      sawOffhookSinceLaunch = false
      offhookAtMs = 0L
      endedAtMs = 0L

      val intent = Intent(Intent.ACTION_CALL).apply {
        data = Uri.parse("tel:${Uri.encode(phoneNumber)}")
        flags = Intent.FLAG_ACTIVITY_NEW_TASK
      }

      try {
        context.startActivity(intent)
      } catch (error: Exception) {
        callLaunchedAtMs = 0L
        lastDialedNumber = null
        CallRecordingService.cleanup("Call launch failed")
        throw error
      }
    }
  }

  @RequiresApi(Build.VERSION_CODES.S)
  private fun registerModernCallback(context: Context, manager: TelephonyManager) {
    val cb = object : TelephonyCallback(), TelephonyCallback.CallStateListener {
      override fun onCallStateChanged(state: Int) {
        handleNativeCallState(state, null)
      }
    }
    manager.registerTelephonyCallback(context.mainExecutor, cb)
    telephonyCallback = cb
    android.util.Log.d("CALLSTATE", "TelephonyCallback registered (API 31+)")
  }

  private fun startListening() {
    val context = appContext.reactContext ?: return

    if (
      ContextCompat.checkSelfPermission(
        context,
        Manifest.permission.READ_PHONE_STATE
      ) != PackageManager.PERMISSION_GRANTED
    ) {
      android.util.Log.e("CALLSTATE", "READ_PHONE_STATE permission NOT granted")
      return
    }

    if (telephonyManager != null && (telephonyCallback != null || phoneStateListener != null)) {
      return
    }

    val manager = context.getSystemService(TelephonyManager::class.java) ?: return
    telephonyManager = manager

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      try {
        registerModernCallback(context, manager)
        return
      } catch (err: Exception) {
        android.util.Log.w("CALLSTATE", "Modern TelephonyCallback failed, falling back: ${err.message}")
      }
    }

    @Suppress("DEPRECATION")
    val listener = object : PhoneStateListener() {
      @Deprecated("Deprecated in Java")
      override fun onCallStateChanged(state: Int, phoneNumber: String?) {
        handleNativeCallState(state, phoneNumber)
      }
    }
    phoneStateListener = listener
    @Suppress("DEPRECATION")
    manager.listen(listener, PhoneStateListener.LISTEN_CALL_STATE)
    android.util.Log.d("CALLSTATE", "PhoneStateListener registered")
  }

  private fun stopListening() {
    telephonyManager?.let { manager ->
      if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
        (telephonyCallback as? TelephonyCallback)?.let { cb ->
          try {
            manager.unregisterTelephonyCallback(cb)
          } catch (_: Exception) {}
        }
      }
      @Suppress("DEPRECATION")
      phoneStateListener?.let { listener ->
        try {
          manager.listen(listener, PhoneStateListener.LISTEN_NONE)
        } catch (_: Exception) {}
      }
    }

    telephonyCallback = null
    phoneStateListener = null
    telephonyManager = null
  }
}
