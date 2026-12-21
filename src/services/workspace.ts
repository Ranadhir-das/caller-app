/**
 * Multi-Tenant Runtime Workspace Configuration for Single-Binary Vaani SaaS Android App.
 *
 * Allows ONE universal APK to connect to any customer tenant (`<slug>.vaaniapp.co.in`),
 * custom enterprise domain, or the built-in Live Demo (`demo.vaaniapp.co.in`) with zero rebuilds.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

export type WorkspaceConfig = {
  slug: string;
  companyName: string;
  crmBaseUrl: string;
  apiBaseUrl: string;
  isDemo: boolean;
  primaryColor?: string;
  resolvedAt: string;
};

const WORKSPACE_STORAGE_KEY = 'vaani_active_workspace_v1';

const DEFAULT_SAAS_BASE_DOMAIN = (
  process.env.EXPO_PUBLIC_SAAS_BASE_DOMAIN || 'vaaniapp.co.in'
).replace(/^https?:\/\//i, '').replace(/\/+$/, '');

const DISCOVERY_ORIGINS = [
  (process.env.EXPO_PUBLIC_SAAS_DISCOVERY_URL || '').replace(/\/+$/, ''),
  `https://app.${DEFAULT_SAAS_BASE_DOMAIN}`,
  `https://demo.${DEFAULT_SAAS_BASE_DOMAIN}`,
].filter(Boolean);

export const DEMO_WORKSPACE: WorkspaceConfig = {
  slug: 'demo',
  companyName: 'Vaani Live Demo',
  crmBaseUrl: `https://demo.${DEFAULT_SAAS_BASE_DOMAIN}`,
  apiBaseUrl: `https://demo.${DEFAULT_SAAS_BASE_DOMAIN}/api/v1`,
  isDemo: true,
  primaryColor: '#2563EB',
  resolvedAt: 'preset',
};

function buildInitialWorkspace(): WorkspaceConfig {
  const envUrl = (process.env.EXPO_PUBLIC_API_BASE_URL || '').trim().replace(/\/+$/, '');
  if (envUrl) {
    const crmBase = envUrl.replace(/\/api\/v1$/, '');
    const apiBase = envUrl.endsWith('/api/v1') ? envUrl : `${crmBase}/api/v1`;
    const isDemo = crmBase.includes('demo.');
    return {
      slug: isDemo ? 'demo' : 'default',
      companyName: isDemo ? 'Vaani Live Demo' : 'Vaani Workspace',
      crmBaseUrl: crmBase,
      apiBaseUrl: apiBase,
      isDemo,
      resolvedAt: 'env',
    };
  }
  return { ...DEMO_WORKSPACE };
}

let activeWorkspace: WorkspaceConfig = buildInitialWorkspace();
let hydrated = false;
const listeners = new Set<(ws: WorkspaceConfig) => void>();

function notifyListeners() {
  listeners.forEach((fn) => {
    try {
      fn(activeWorkspace);
    } catch {
      // Ignore subscriber errors
    }
  });
}

export function getActiveWorkspace(): WorkspaceConfig {
  return activeWorkspace;
}

export function getActiveWorkspaceSlug(): string {
  return activeWorkspace.slug || 'default';
}

export function getActiveApiBaseUrl(): string {
  return activeWorkspace.apiBaseUrl;
}

export function getActiveCrmBaseUrl(): string {
  return activeWorkspace.crmBaseUrl;
}

export function subscribeWorkspace(listener: (ws: WorkspaceConfig) => void): () => void {
  listeners.add(listener);
  listener(activeWorkspace);
  return () => {
    listeners.delete(listener);
  };
}

/** Tenant-namespaced AsyncStorage key preventing any cross-tenant local state bleed. */
export function tenantStorageKey(baseKey: string, userId?: number | string | null): string {
  const slug = encodeURIComponent(getActiveWorkspaceSlug());
  const host = encodeURIComponent(getActiveCrmBaseUrl());
  const userPart = userId != null ? `:${userId}` : '';
  return `@vaani-tenant:${slug}:${host}${userPart}:${baseKey}`;
}

export async function hydrateWorkspace(): Promise<WorkspaceConfig> {
  if (hydrated) return activeWorkspace;
  try {
    const raw = await AsyncStorage.getItem(WORKSPACE_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<WorkspaceConfig>;
      if (parsed && typeof parsed.apiBaseUrl === 'string' && parsed.apiBaseUrl.startsWith('http')) {
        const crm = (parsed.crmBaseUrl || parsed.apiBaseUrl.replace(/\/api\/v1$/, '')).replace(/\/+$/, '');
        const api = parsed.apiBaseUrl.replace(/\/+$/, '');
        activeWorkspace = {
          slug: String(parsed.slug || 'default').toLowerCase(),
          companyName: String(parsed.companyName || 'Vaani Workspace'),
          crmBaseUrl: crm,
          apiBaseUrl: api.endsWith('/api/v1') ? api : `${crm}/api/v1`,
          isDemo: Boolean(parsed.isDemo),
          primaryColor: parsed.primaryColor,
          resolvedAt: parsed.resolvedAt || new Date().toISOString(),
        };
      }
    }
  } catch {
    // Fall back to default workspace
  } finally {
    hydrated = true;
    notifyListeners();
  }
  return activeWorkspace;
}

export async function setActiveWorkspace(ws: WorkspaceConfig): Promise<WorkspaceConfig> {
  const crm = ws.crmBaseUrl.replace(/\/+$/, '');
  const api = (ws.apiBaseUrl || `${crm}/api/v1`).replace(/\/+$/, '');
  activeWorkspace = {
    ...ws,
    slug: ws.slug.trim().toLowerCase(),
    crmBaseUrl: crm,
    apiBaseUrl: api.endsWith('/api/v1') ? api : `${crm}/api/v1`,
    resolvedAt: ws.resolvedAt || new Date().toISOString(),
  };
  hydrated = true;
  await AsyncStorage.setItem(WORKSPACE_STORAGE_KEY, JSON.stringify(activeWorkspace)).catch(() => {});
  notifyListeners();
  return activeWorkspace;
}

export async function selectDemoWorkspace(): Promise<WorkspaceConfig> {
  return setActiveWorkspace({
    ...DEMO_WORKSPACE,
    resolvedAt: new Date().toISOString(),
  });
}

export function normalizeSlugInput(rawInput: string): { slug: string; customOrigin?: string } {
  const trimmed = String(rawInput || '').trim();
  if (!trimmed) return { slug: '' };

  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const parsed = new URL(trimmed);
      const origin = `${parsed.protocol}//${parsed.host}`;
      const suffix = `.${DEFAULT_SAAS_BASE_DOMAIN}`;
      if (parsed.hostname.toLowerCase().endsWith(suffix)) {
        const sub = parsed.hostname.toLowerCase().slice(0, -suffix.length);
        if (sub && !sub.includes('.')) {
          return { slug: sub, customOrigin: origin };
        }
      }
      return { slug: parsed.hostname.toLowerCase().replace(/[^a-z0-9-]+/g, '-'), customOrigin: origin };
    } catch {
      return { slug: '' };
    }
  }

  const lower = trimmed.toLowerCase();
  const suffix = `.${DEFAULT_SAAS_BASE_DOMAIN}`;
  const cleaned = lower.endsWith(suffix) ? lower.slice(0, -suffix.length) : lower;
  const slug = cleaned.replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);
  return { slug };
}

/**
 * Resolve a company workspace code (e.g. "acme", "demo") or full HTTPS URL via the
 * public Vaani workspace discovery API and activate it immediately.
 */
export async function resolveAndSelectWorkspace(rawInput: string): Promise<WorkspaceConfig> {
  const { slug, customOrigin } = normalizeSlugInput(rawInput);
  if (!slug) {
    throw new Error('Enter your workspace code (e.g. "acme" or "demo") or server URL.');
  }

  if (slug === 'demo' && !customOrigin) {
    return selectDemoWorkspace();
  }

  // Custom non-vaani HTTPS origin (e.g. enterprise dedicated server or local dev)
  if (customOrigin && !customOrigin.endsWith(`.${DEFAULT_SAAS_BASE_DOMAIN}`)) {
    return setActiveWorkspace({
      slug,
      companyName: customOrigin.replace(/^https?:\/\//i, ''),
      crmBaseUrl: customOrigin,
      apiBaseUrl: `${customOrigin}/api/v1`,
      isDemo: false,
      resolvedAt: new Date().toISOString(),
    });
  }

  // Resolve via SaaS discovery API
  let lastError: Error | null = null;
  for (const origin of DISCOVERY_ORIGINS) {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const resp = await fetch(
        `${origin}/api/v1/public/workspaces/resolve/?slug=${encodeURIComponent(slug)}`,
        {
          method: 'GET',
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        }
      ).finally(() => clearTimeout(timer));

      const data = await resp.json().catch(() => null);
      if (resp.ok && data && typeof data.api_base_url === 'string') {
        const crm = String(data.web_base_url || data.api_base_url).replace(/\/+$/, '').replace(/\/api\/v1$/, '');
        return setActiveWorkspace({
          slug: String(data.workspace_slug || slug).toLowerCase(),
          companyName: String(data.company_name || slug),
          crmBaseUrl: crm,
          apiBaseUrl: `${crm}/api/v1`,
          isDemo: Boolean(data.is_demo),
          primaryColor: typeof data.primary_color === 'string' ? data.primary_color : undefined,
          resolvedAt: new Date().toISOString(),
        });
      }
      if (resp.status === 404 || resp.status === 403 || resp.status === 400) {
        throw new Error((data && typeof data.detail === 'string' && data.detail) || `Workspace "${slug}" was not found.`);
      }
    } catch (err) {
      if (err instanceof Error && (err.message.includes('not found') || err.message.includes('paused') || err.message.includes('suspended'))) {
        throw err;
      }
      lastError = err instanceof Error ? err : new Error(String(err));
    }
  }

  throw lastError || new Error(`Could not resolve workspace "${slug}". Check your internet connection and workspace code.`);
}
