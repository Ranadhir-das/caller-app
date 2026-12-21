import {
  getActiveApiBaseUrl,
  getActiveCrmBaseUrl,
  getActiveWorkspaceSlug,
} from './workspace';

export const getApiBaseUrl = () => getActiveApiBaseUrl();
export const getCrmBaseUrl = () => getActiveCrmBaseUrl();
export const getAppDownloadUrl = () => `${getActiveCrmBaseUrl()}/app/`;

// Backwards-compatible static defaults (prefer getApiBaseUrl() / getCrmBaseUrl() for dynamic multi-tenant calls)
export const API_BASE_URL = (
  process.env.EXPO_PUBLIC_API_BASE_URL || "https://demo.vaaniapp.co.in/api/v1"
).replace(/\/+$/, "");

export const CRM_BASE_URL = API_BASE_URL.replace(/\/api\/v1$/, "");
export const APP_DOWNLOAD_URL = `${CRM_BASE_URL}/app/`;

type ApiOptions = {
  method?: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  body?: unknown;
  token?: string;
  signal?: AbortSignal;
  suppressErrorLog?: boolean;
  timeoutMs?: number;
};

const DEFAULT_API_TIMEOUT_MS = 20_000;

export class ApiError extends Error {
  constructor(message: string, public status: number, public details?: unknown) { super(message); this.name = 'ApiError'; }
}

export function apiAuthHeaders(token: string): Record<string, string> {
  const headers: Record<string, string> = { Authorization: `Token ${token}` };
  const slug = getActiveWorkspaceSlug();
  if (slug && slug !== 'default') {
    headers['X-Workspace-Slug'] = slug;
  }
  return headers;
}

/** Binary downloads use the same API origin and employee credential as JSON requests. */
export async function apiDownloadFile(endpoint: string, destination: string, token: string, signal?: AbortSignal) {
  if (!token) throw new ApiError('Please sign in again to open this attachment.', 401);
  if (!endpoint.startsWith('/') || endpoint.startsWith('//') || endpoint.includes('://')) {
    throw new Error('Invalid attachment address.');
  }
  const FS = await import('expo-file-system/legacy');
  const task = FS.createDownloadResumable(`${getApiBaseUrl()}${endpoint}`, destination, {
    headers: { ...apiAuthHeaders(token), Accept: '*/*', 'Cache-Control': 'no-store' },
  });
  let cancellation: Promise<void> | undefined;
  let interrupted: Error | undefined;
  let interrupt!: (error: Error) => void;
  const cancelled = new Promise<never>((_, reject) => { interrupt = reject; });
  const cancel = (message: string) => {
    if (cancellation) return;
    interrupted = new Error(message);
    cancellation = task.cancelAsync().catch(() => {});
    void cancellation.then(() => interrupt(interrupted!));
  };
  const onAbort = () => cancel('Attachment download cancelled.');
  const timer = setTimeout(() => cancel('Download timed out. Check your connection and try again.'), 90_000);
  signal?.addEventListener('abort', onAbort);
  try {
    if (signal?.aborted) throw new Error('Attachment download cancelled.');
    const result = await Promise.race([task.downloadAsync(), cancelled]);
    if (interrupted) throw interrupted;
    if (!result) throw new Error('Attachment download was interrupted. Please try again.');
    if (result.status !== 200) {
      const message = result.status === 401 ? 'Your session has expired. Please sign in again to open this attachment.'
        : result.status === 403 ? 'You do not have permission to open this attachment.'
        : result.status === 404 ? 'This attachment is no longer available.'
        : 'Could not download the attachment. Please try again.';
      throw new ApiError(message, result.status);
    }
    return result;
  } catch (error) {
    await cancellation;
    await FS.deleteAsync(destination, { idempotent: true }).catch(() => {});
    if (error instanceof ApiError || interrupted || signal?.aborted) throw interrupted || error;
    // Native errors can contain request details; expose only a safe, useful message.
    throw new Error('Could not download the attachment. Check your connection and available storage, then try again.');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export async function apiRequest<T>(
  endpoint: string,
  options: ApiOptions = {}
): Promise<T> {
  const {
    method = "GET",
    body,
    token,
  } = options;

  const headers: Record<string, string> = {
    Accept: "application/json",
    "Content-Type": "application/json",
    "Cache-Control": "no-cache, no-store, must-revalidate",
    Pragma: "no-cache",
  };

  if (token) {
    Object.assign(headers, apiAuthHeaders(token));
  } else {
    const slug = getActiveWorkspaceSlug();
    if (slug && slug !== 'default') {
      headers['X-Workspace-Slug'] = slug;
    }
  }

  const timeoutMs = options.timeoutMs ?? DEFAULT_API_TIMEOUT_MS;
  const controller = new AbortController();
  let timedOut = false;
  const onExternalAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) {
      controller.abort();
    } else {
      options.signal.addEventListener("abort", onExternalAbort, { once: true });
    }
  }
  const timer =
    timeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, timeoutMs)
      : null;

  const baseUrl = getApiBaseUrl();
  let response: Response;
  try {
    response = await fetch(`${baseUrl}${endpoint}`, {
      method,
      headers,
      signal: controller.signal,
      body: body !== undefined ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
    }).catch((err) => {
      if (timedOut) {
        throw new ApiError(
          "Request timed out. Please check your connection and try again.",
          408
        );
      }
      if (options.signal?.aborted) {
        throw err;
      }
      throw new Error(
        `Cannot reach Vaani workspace at ${baseUrl}. Check your internet connection or workspace code.`
      );
    });
  } finally {
    if (timer) clearTimeout(timer);
    if (options.signal) options.signal.removeEventListener("abort", onExternalAbort);
  }

  let data: any = null;

  try {
    data = await response.json();
  } catch {
    // Response has no JSON body.
  }

  if (!response.ok) {
    if (!options.suppressErrorLog) console.error(
      "API ERROR:",
      response.status,
      data
    );

    if (response.status === 402 || data?.code === 'WORKSPACE_SUSPENDED') {
      throw new ApiError(
        (data && typeof data.detail === 'string' && data.detail) ||
          'This workspace subscription is paused. Please contact your administrator to renew.',
        response.status,
        data
      );
    }

    throw new ApiError(data ? extractErrorMessage(data) : `Request failed (HTTP ${response.status}). Please check the server endpoint.`, response.status, data);
  }

  return data as T;
}

/**
 * DRF returns either `{detail: "..."}` / `{non_field_errors: [...]}` for
 * general errors, or `{field_name: ["message"]}` for per-field validation
 * errors (e.g. signup). Surface whichever is present.
 */
function extractErrorMessage(data: any): string {
  if (!data || typeof data !== "object") {
    return "Something went wrong. Please try again.";
  }
  if (typeof data.detail === "string") return data.detail;
  if (typeof data.callback_at === "string") return data.callback_at;
  if (Array.isArray(data.non_field_errors) && typeof data.non_field_errors[0] === "string") {
    return data.non_field_errors[0];
  }
  if (typeof data.message === "string") return data.message;
  if (typeof data.error === "string") return data.error;

  for (const [field, value] of Object.entries(data)) {
    if (Array.isArray(value) && typeof value[0] === "string") {
      return value[0];
    }
    if (typeof value === "string") return value;
  }
  return "Something went wrong. Please try again.";
}
