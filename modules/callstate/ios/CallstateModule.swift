import ExpoModulesCore

internal final class IosUnsupportedCallstateException: Exception {
  override var code: String {
    "ERR_IOS_UNSUPPORTED_CALLSTATE"
  }

  override var reason: String {
    "Native Callstate direct dialing and automatic cellular call recording are not supported on iOS. Use the iOS manual calling workflow."
  }
}

public class CallstateModule: Module {
  public func definition() -> ModuleDefinition {
    Name("Callstate")

    Events("onCallStateChanged")

    Function("startMonitoring") {
      // Passive no-op on iOS; Android TelephonyManager call-state monitoring is not used on iOS.
    }

    Function("getCurrentState") { () -> String in
      return "IDLE"
    }

    Function("startCall") { (_: String) in
      throw IosUnsupportedCallstateException()
    }

    AsyncFunction("prepareRecording") { () -> Bool in
      throw IosUnsupportedCallstateException()
    }

    AsyncFunction("startRecording") { () -> String? in
      throw IosUnsupportedCallstateException()
    }

    AsyncFunction("stopRecording") { () -> String? in
      throw IosUnsupportedCallstateException()
    }

    Function("isRecording") { () -> Bool in
      return false
    }

    Function("getRecordingPath") { () -> String? in
      return nil
    }

    Function("getRecordingWarning") { () -> String? in
      return "Automatic cellular call recording is not supported on iOS."
    }
  }
}
