import AsyncStorage from "@react-native-async-storage/async-storage";
import * as SecureStore from "expo-secure-store";
import { Platform } from "react-native";
import { apiRequest } from "./api";

const TOKEN_KEY = "caller_auth_token";
const SESSION_KEY = "caller_session_id";
export const IOS_INSTALL_MARKER_KEY = "vaani.ios.install_marker.v1";

function getSecureStoreWriteOptions(): SecureStore.SecureStoreOptions | undefined {
  if (
    Platform.OS === "ios" &&
    typeof SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY === "number"
  ) {
    return { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
  }
  return undefined;
}

export type IosKeychainHygieneResult = {
  clean: boolean;
  scrubbed: boolean;
  reason?: string;
};

/**
 * iOS Keychain entries survive app uninstallation, whereas AsyncStorage lives in
 * the app sandbox and is wiped on uninstall. On a fresh iOS installation (marker absent),
 * scrub any residual Keychain session credentials (`caller_auth_token`, `caller_session_id`),
 * verify both read back as `null`, and only write the marker after verified deletion.
 * Fails closed (`clean: false`) if deletion or verification cannot be confirmed.
 */
export async function ensureIosFreshInstallKeychainHygiene(): Promise<IosKeychainHygieneResult> {
  if (Platform.OS !== "ios") {
    return { clean: true, scrubbed: false };
  }

  try {
    const marker = await AsyncStorage.getItem(IOS_INSTALL_MARKER_KEY);
    if (marker === "1") {
      return { clean: true, scrubbed: false };
    }

    await Promise.allSettled([
      SecureStore.deleteItemAsync(TOKEN_KEY),
      SecureStore.deleteItemAsync(SESSION_KEY),
    ]);

    const [remainingToken, remainingSession] = await Promise.all([
      SecureStore.getItemAsync(TOKEN_KEY),
      SecureStore.getItemAsync(SESSION_KEY),
    ]);

    if (remainingToken !== null || remainingSession !== null) {
      return {
        clean: false,
        scrubbed: false,
        reason: "Residual iOS Keychain session credentials could not be cleared.",
      };
    }

    await AsyncStorage.setItem(IOS_INSTALL_MARKER_KEY, "1");
    return { clean: true, scrubbed: true };
  } catch (error) {
    return {
      clean: false,
      scrubbed: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

export type { UserCapabilities } from './capabilities';
export { isCallerCapable, isCounselorCapable, isDualRole, isFaceVerificationExempt } from './capabilities';

export type LoggedInUser = {
  id: number;
  username: string;
  email: string;
  name: string;
  role: string;
  capabilities?: import('./capabilities').UserCapabilities;
  needs_onboarding?: boolean;
  can_manage_apostille_leads?: boolean;
  can_contact_via_message?: boolean;
  shift_workflow_enabled?: boolean;
  shift_geofence_enforced?: boolean;
  location_tracking_enabled?: boolean;
};

export type LoginChallenge = {
  status: "PENDING" | "ENROLLMENT_REQUIRED" | "PHOTO_REQUIRED";
  challenge?: string;
  expires_in?: number;
  photo_required?: boolean;
  review_note?: string;
  detail?: string;
};

export type VerifyLoginResult =
  | { status: "PENDING"; detail: string }
  | { token: string; session_id: string; user: LoggedInUser };

/** Step 1: credentials only. Never returns a token; returns a camera challenge instead. */
export async function beginLogin(
  username: string,
  password: string
): Promise<LoginChallenge> {
  return apiRequest<LoginChallenge>("/mobile/login/", {
    method: "POST",
    body: {
      username,
      password,
    },
  });
}

export type AuthGpsLocation = {
  latitude: number;
  longitude: number;
  accuracy?: number;
  recorded_at?: string;
  is_mocked?: boolean;
};

/** Step 2: submit the challenge (with a photo when the server required one) to receive a token.
 *  `location` submits real GPS coordinates, accuracy, and timestamp for server geofence verification. */
export async function verifyLogin(
  challenge: string,
  photo?: string,
  consent?: boolean,
  location?: AuthGpsLocation | null,
  login_remark?: string
): Promise<VerifyLoginResult> {
  const response = await apiRequest<VerifyLoginResult>("/mobile/login/verify/", {
    method: "POST",
    body: {
      challenge,
      photo,
      consent,
      latitude: location?.latitude,
      longitude: location?.longitude,
      accuracy: location?.accuracy,
      recorded_at: location?.recorded_at,
      timestamp: location?.recorded_at,
      is_mocked: location?.is_mocked ?? false,
      login_remark: login_remark?.trim() || undefined,
    },
  });

  if ("token" in response) {
    const writeOptions = getSecureStoreWriteOptions();
    if (writeOptions) {
      await SecureStore.setItemAsync(TOKEN_KEY, response.token, writeOptions);
      await SecureStore.setItemAsync(SESSION_KEY, response.session_id, writeOptions);
    } else {
      await SecureStore.setItemAsync(TOKEN_KEY, response.token);
      await SecureStore.setItemAsync(SESSION_KEY, response.session_id);
    }
  }

  return response;
}

export type SignupInput = {
  username: string;
  password: string;
  first_name: string;
  last_name?: string;
  email: string;
  phone: string;
  photo: string;
  consent: boolean;
};

export type SignupResult = { status: "PENDING"; detail: string };

/** New employee registration. Always ends in PENDING — an administrator must approve
 *  the enrollment photo before the account can sign in. Never returns a token. */
export async function signup(input: SignupInput): Promise<SignupResult> {
  return apiRequest<SignupResult>("/mobile/signup/", {
    method: "POST",
    body: input,
  });
}

export async function getStoredToken() {
  const token = await SecureStore.getItemAsync(TOKEN_KEY);
  return token;
}

export async function getStoredSessionId() {
  return SecureStore.getItemAsync(SESSION_KEY);
}

export async function getCurrentUser(
  token: string
): Promise<LoggedInUser> {
  return apiRequest<LoggedInUser>("/mobile/me/", {
    token,
  });
}

export async function logout(options: {preserveLocationQueue?:boolean} = {}): Promise<void> {
  // Stop and make a bounded flush before invalidating the existing credential.
  const { stopEmployeeLocation } = await import('./employeeLocation');
  await stopEmployeeLocation(!options.preserveLocationQueue, !options.preserveLocationQueue);
  const token = await getStoredToken();
  const session_id = await SecureStore.getItemAsync(SESSION_KEY);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 5000);
  try {
    if (token && session_id) await apiRequest('/mobile/session/', { token, method: 'POST', signal:controller.signal, suppressErrorLog:true, body: { session_id, action: 'logout', active: false } });
  } catch { /* Local logout must still stop collection while offline or after expiry. */ }
  finally {
    clearTimeout(timer);
    await SecureStore.deleteItemAsync(TOKEN_KEY);
    await SecureStore.deleteItemAsync(SESSION_KEY);
  }
}

export async function sessionHeartbeat(token: string, active: boolean) {
  let session_id = await SecureStore.getItemAsync(SESSION_KEY);
  if (!session_id) {
    const result = await apiRequest<{session_id: string}>('/mobile/session/', {token, method: 'POST', body: {action: 'start'}});
    session_id = result.session_id;
    const writeOptions = getSecureStoreWriteOptions();
    if (writeOptions) {
      await SecureStore.setItemAsync(SESSION_KEY, session_id, writeOptions);
    } else {
      await SecureStore.setItemAsync(SESSION_KEY, session_id);
    }
  }
  await apiRequest('/mobile/session/', {token, method: 'POST', body: {session_id, action: 'heartbeat', active}});
}
