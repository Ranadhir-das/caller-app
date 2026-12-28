import { Platform, Share } from 'react-native';
import { requireOptionalNativeModule } from 'expo-modules-core';
import * as FS from 'expo-file-system/legacy';
import { API_BASE_URL, apiAuthHeaders, apiDownloadFile, apiRequest } from './api';
import { openAuthenticatedAttachment, safeAttachmentFilename } from './noticeAttachments';

export interface FeeStructureItem {
  id: number;
  institute_id: number;
  institute_name: string;
  institute_city: string;
  country_id: number;
  country_name: string;
  course_name: string;
  academic_year: string;
  title: string;
  notes: string;
  original_filename: string;
  mime_type: string;
  file_type: 'pdf' | 'image';
  file_size: number;
  file_endpoint: string;
  updated_at: string | null;
}

export interface FeeInstituteGroup {
  id: number;
  country_id: number;
  name: string;
  city: string;
  courses: FeeStructureItem[];
  fee_count: number;
}

export interface FeeCountryGroup {
  id: number;
  name: string;
  code: string;
  sort_order: number;
  institutes: FeeInstituteGroup[];
  institute_count: number;
  fee_count: number;
}

export interface FeeStructureCatalogResponse {
  countries: FeeCountryGroup[];
  total_countries: number;
  total_institutes: number;
  total_fee_structures: number;
}

export interface FeeCatalogSearchHit {
  country: FeeCountryGroup;
  institute: FeeInstituteGroup;
  fee: FeeStructureItem;
}

export interface RenderedPdfPage {
  pageNumber: number;
  uri: string;
  width: number;
  height: number;
}

export interface RenderedPdfResult {
  pageCount: number;
  renderedCount: number;
  pages: RenderedPdfPage[];
}

type NativeFeeDocTools = {
  renderPdfPages(fileUri: string, maxWidthPx: number, maxPages: number): Promise<RenderedPdfResult>;
  shareFile(
    fileUri: string,
    mimeType: string,
    subject: string | null,
    text: string | null,
    chooserTitle: string | null,
  ): Promise<boolean>;
  openFile(fileUri: string, mimeType: string): Promise<boolean>;
};

const FEE_CACHE_MAX_AGE_SECONDS = 24 * 60 * 60;
const inFlightDownloads = new Map<string, Promise<string>>();

function getNativeFeeDocTools(): NativeFeeDocTools | null {
  if (Platform.OS !== 'android') return null;
  return requireOptionalNativeModule<NativeFeeDocTools>('FeeDocTools');
}

export function feeStructureFileEndpoint(feeId: number): string {
  if (!Number.isSafeInteger(feeId) || feeId <= 0) {
    throw new Error('Invalid fee structure document.');
  }
  return `/mobile/fee-structures/${feeId}/file/`;
}

/**
 * Authenticated image source helper (retained for reference/fallbacks;
 * inline previews use local cached file:// URIs via `ensureFeeStructureLocalFile`
 * so Android Fabric/Fresco never drops Authorization headers).
 */
export function feeStructureImageSource(feeId: number, token: string) {
  return {
    uri: `${API_BASE_URL}${feeStructureFileEndpoint(feeId)}`,
    headers: apiAuthHeaders(token),
  };
}

export function isPdfFeeItem(
  item: Pick<FeeStructureItem, 'file_type' | 'mime_type' | 'original_filename'>,
): boolean {
  if (item.file_type === 'pdf') return true;
  if ((item.mime_type || '').toLowerCase().includes('pdf')) return true;
  return (item.original_filename || '').toLowerCase().endsWith('.pdf');
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  const kb = bytes / 1024;
  if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
  const mb = kb / 1024;
  return `${mb.toFixed(mb < 10 ? 2 : 1)} MB`;
}

/**
 * Computes a natural-aspect-ratio display height for an image or rendered PDF page
 * within the current responsive card width without cropping or distortion.
 */
export function computeResponsiveMediaHeight(
  naturalWidth: number,
  naturalHeight: number,
  containerWidth: number,
  minHeight = 180,
  maxHeight = 1200,
): number {
  const safeContainerW = Number.isFinite(containerWidth) && containerWidth > 0 ? containerWidth : 320;
  if (
    !Number.isFinite(naturalWidth) ||
    !Number.isFinite(naturalHeight) ||
    naturalWidth <= 0 ||
    naturalHeight <= 0
  ) {
    return Math.round(Math.min(maxHeight, Math.max(minHeight, safeContainerW * 1.25)));
  }
  const naturalScaled = (safeContainerW * naturalHeight) / naturalWidth;
  return Math.round(Math.min(maxHeight, Math.max(minHeight, naturalScaled)));
}

/**
 * Builds a clean, student-friendly caption when sharing a fee sheet to WhatsApp or other apps.
 * Never includes internal API URLs, tokens, or private admin notes.
 */
export function buildFeeShareText(
  item: Pick<
    FeeStructureItem,
    'institute_name' | 'institute_city' | 'country_name' | 'course_name' | 'academic_year' | 'title'
  >,
): string {
  const yearPart = item.academic_year?.trim() ? ` (${item.academic_year.trim()})` : '';
  const locationPart = [item.institute_city?.trim(), item.country_name?.trim()]
    .filter(Boolean)
    .join(', ');
  const lines = [
    `${item.institute_name} — ${item.course_name}${yearPart} Fee Structure`,
  ];
  if (locationPart) {
    lines.push(`Location: ${locationPart}`);
  }
  if (item.title?.trim()) {
    lines.push(item.title.trim());
  }
  return lines.join('\n');
}

export function feeCacheVersionKey(
  item: Pick<FeeStructureItem, 'id' | 'file_size' | 'updated_at'>,
): string {
  const updatedSlug = (item.updated_at || 'v1').replace(/[^a-zA-Z0-9]/g, '').slice(-14) || 'v1';
  const sizeSlug = Number.isFinite(item.file_size) && item.file_size > 0 ? String(item.file_size) : '0';
  return `fee-${item.id}-${sizeSlug}-${updatedSlug}`;
}

function feeCacheRoot(): string {
  if (!FS.cacheDirectory) {
    throw new Error('Local document cache is unavailable. Please restart the app.');
  }
  return `${FS.cacheDirectory}fee-structures/`;
}

/** Remove stale cached fee sheets older than 24 hours without touching active files. */
export async function cleanupFeeStructureCache(): Promise<void> {
  try {
    const root = feeCacheRoot();
    if (!(await FS.getInfoAsync(root)).exists) return;
    const cutoff = Date.now() / 1000 - FEE_CACHE_MAX_AGE_SECONDS;
    for (const entry of await FS.readDirectoryAsync(root)) {
      if (!/^fee-\d+-\d+-[a-zA-Z0-9]+$/.test(entry)) continue;
      const dir = `${root}${entry}/`;
      const info = await FS.getInfoAsync(dir);
      if (info.exists && typeof info.modificationTime === 'number' && info.modificationTime < cutoff) {
        await FS.deleteAsync(dir, { idempotent: true });
      }
    }
  } catch {
    /* Cache cleanup must never interrupt browsing or sharing. */
  }
}

/**
 * Downloads a fee structure file (JPEG/PNG/WebP/PDF) once into Vaani's private cache
 * using the authenticated `Token` header and returns its local `file://` URI.
 * Reuses the cached local file automatically on repeat views, zoom, or sharing.
 */
export async function ensureFeeStructureLocalFile(
  item: FeeStructureItem,
  token: string,
  signal?: AbortSignal,
): Promise<string> {
  if (!token) throw new Error('Please sign in again to load this fee structure.');
  const endpoint = feeStructureFileEndpoint(item.id);
  const mime = (item.mime_type || (isPdfFeeItem(item) ? 'application/pdf' : 'image/jpeg'))
    .toLowerCase()
    .split(';')[0]
    .trim();
  const dir = `${feeCacheRoot()}${feeCacheVersionKey(item)}/`;
  const filename = safeAttachmentFilename(
    item.original_filename || `${item.course_name}-fee.${isPdfFeeItem(item) ? 'pdf' : 'jpg'}`,
    mime,
  );
  const destination = `${dir}${filename}`;

  const existingInfo = await FS.getInfoAsync(destination);
  if (existingInfo.exists && !existingInfo.isDirectory && (existingInfo.size || 0) > 0) {
    return destination;
  }

  const dedupeKey = `${token}:${destination}`;
  const existingTask = inFlightDownloads.get(dedupeKey);
  if (existingTask) return existingTask;

  const task = (async () => {
    await FS.makeDirectoryAsync(dir, { intermediates: true });
    const tempDestination = `${destination}.part`;
    try {
      const result = await apiDownloadFile(endpoint, tempDestination, token, signal);
      if (signal?.aborted) throw new Error('Download cancelled.');
      const partInfo = await FS.getInfoAsync(tempDestination);
      if (!partInfo.exists || partInfo.isDirectory || (partInfo.size || 0) === 0) {
        throw new Error('The fee sheet file is empty or incomplete. Please try again.');
      }
      const responseType = (
        result.mimeType ||
        Object.entries(result.headers || {}).find(([k]) => k.toLowerCase() === 'content-type')?.[1] ||
        mime
      )
        .split(';')[0]
        .trim()
        .toLowerCase();
      if (['text/html', 'application/json'].includes(responseType)) {
        throw new Error('Could not load this fee sheet from the server. Please try again.');
      }
      await FS.deleteAsync(destination, { idempotent: true }).catch(() => {});
      await FS.moveAsync({ from: tempDestination, to: destination });
      return destination;
    } catch (err) {
      await FS.deleteAsync(tempDestination, { idempotent: true }).catch(() => {});
      throw err;
    }
  })().finally(() => {
    inFlightDownloads.delete(dedupeKey);
  });

  inFlightDownloads.set(dedupeKey, task);
  return task;
}

/**
 * Renders a locally cached PDF fee structure into crisp page JPEG images for inline viewing
 * using Android's native PdfRenderer (no external PDF viewer required).
 */
export async function renderCachedPdfPages(
  localFileUri: string,
  maxWidthPx = 1200,
  maxPages = 15,
): Promise<RenderedPdfResult | null> {
  const nativeMod = getNativeFeeDocTools();
  if (!nativeMod || typeof nativeMod.renderPdfPages !== 'function') {
    return null;
  }
  return nativeMod.renderPdfPages(localFileUri, Math.round(maxWidthPx), maxPages);
}

/**
 * Opens the native system Share Sheet (showing all installed apps including WhatsApp,
 * WhatsApp Business, Telegram, Gmail, etc.) with the actual fee sheet JPEG/PDF attached.
 */
export async function shareFeeStructureFile(
  item: FeeStructureItem,
  token: string,
  existingLocalUri?: string | null,
  signal?: AbortSignal,
): Promise<void> {
  const localUri = existingLocalUri || (await ensureFeeStructureLocalFile(item, token, signal));
  if (signal?.aborted) return;

  const mime = (item.mime_type || (isPdfFeeItem(item) ? 'application/pdf' : 'image/jpeg'))
    .toLowerCase()
    .split(';')[0]
    .trim();
  const subject = `${item.institute_name} — ${item.course_name} Fee Structure`;
  const caption = buildFeeShareText(item);

  if (Platform.OS === 'android') {
    const nativeMod = getNativeFeeDocTools();
    if (nativeMod && typeof nativeMod.shareFile === 'function') {
      await nativeMod.shareFile(localUri, mime, subject, caption, 'Share Fee Structure');
      return;
    }
    // Fallback if running on an older native binary without FeeDocTools
    const launcher = await import('expo-intent-launcher');
    const contentUri = await FS.getContentUriAsync(localUri);
    await launcher.startActivityAsync('android.intent.action.SEND', {
      type: mime,
      flags: 1,
      extra: {
        'android.intent.extra.STREAM': contentUri,
        'android.intent.extra.SUBJECT': subject,
        'android.intent.extra.TEXT': caption,
      },
    });
    return;
  }

  await Share.share({
    title: subject,
    message: caption,
    url: localUri,
  });
}

/**
 * Searches across all countries, institutes, cities, courses, academic years, titles, and notes.
 * Every whitespace-separated query token must match somewhere in the entry's searchable fields.
 */
export function searchFeeCatalog(
  countries: FeeCountryGroup[],
  query: string,
): FeeCatalogSearchHit[] {
  const tokens = (query || '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) return [];

  const hits: FeeCatalogSearchHit[] = [];
  for (const country of countries) {
    for (const institute of country.institutes) {
      for (const fee of institute.courses) {
        const haystack = [
          country.name,
          country.code,
          institute.name,
          institute.city,
          fee.course_name,
          fee.academic_year,
          fee.title,
          fee.notes,
          fee.original_filename,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase();

        if (tokens.every((tok) => haystack.includes(tok))) {
          hits.push({ country, institute, fee });
        }
      }
    }
  }
  return hits;
}

export function filterInstitutesByQuery(
  institutes: FeeInstituteGroup[],
  query: string,
): FeeInstituteGroup[] {
  const q = (query || '').trim().toLowerCase();
  if (!q) return institutes;
  return institutes.filter((inst) => {
    const courseNames = inst.courses.map((c) => c.course_name).join(' ');
    const hay = `${inst.name} ${inst.city} ${courseNames}`.toLowerCase();
    return hay.includes(q);
  });
}

export async function fetchFeeStructureCatalog(
  token: string,
  filters?: {
    countryId?: number;
    instituteId?: number;
    course?: string;
    q?: string;
  },
  signal?: AbortSignal,
): Promise<FeeStructureCatalogResponse> {
  const params = new URLSearchParams();
  if (filters?.countryId) params.set('country_id', String(filters.countryId));
  if (filters?.instituteId) params.set('institute_id', String(filters.instituteId));
  if (filters?.course?.trim()) params.set('course', filters.course.trim());
  if (filters?.q?.trim()) params.set('q', filters.q.trim());

  const qs = params.toString();
  const endpoint = qs ? `/mobile/fee-structures/?${qs}` : '/mobile/fee-structures/';
  return apiRequest<FeeStructureCatalogResponse>(endpoint, { token, signal });
}

/**
 * Opens the fee sheet (PDF or JPEG/PNG/WebP) in the device's external viewer.
 * Reuses the cached local file when available for instant launch.
 */
export async function openFeeStructureFile(
  item: FeeStructureItem,
  token: string,
  existingLocalUri?: string | null,
  signal?: AbortSignal,
): Promise<void> {
  const mime = (item.mime_type || (isPdfFeeItem(item) ? 'application/pdf' : 'image/jpeg'))
    .toLowerCase()
    .split(';')[0]
    .trim();

  if (Platform.OS === 'android') {
    const nativeMod = getNativeFeeDocTools();
    if (nativeMod && typeof nativeMod.openFile === 'function') {
      const localUri = existingLocalUri || (await ensureFeeStructureLocalFile(item, token, signal));
      if (signal?.aborted) return;
      await nativeMod.openFile(localUri, mime);
      return;
    }
  }

  return openAuthenticatedAttachment(
    feeStructureFileEndpoint(item.id),
    {
      id: item.id,
      original_filename: item.original_filename,
      mime_type: mime,
      file_size: item.file_size,
    },
    token,
    signal,
  );
}
