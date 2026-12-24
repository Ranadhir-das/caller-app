import { API_BASE_URL, apiAuthHeaders, apiRequest } from './api';
import { openAuthenticatedAttachment } from './noticeAttachments';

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

export function feeStructureFileEndpoint(feeId: number): string {
  if (!Number.isSafeInteger(feeId) || feeId <= 0) {
    throw new Error('Invalid fee structure document.');
  }
  return `/mobile/fee-structures/${feeId}/file/`;
}

/**
 * Authenticated image source for inline React Native `<Image>`.
 * Credentials are passed strictly in HTTP headers — never embedded in the URL.
 */
export function feeStructureImageSource(feeId: number, token: string) {
  return {
    uri: `${API_BASE_URL}${feeStructureFileEndpoint(feeId)}`,
    headers: apiAuthHeaders(token),
  };
}

export function isPdfFeeItem(item: Pick<FeeStructureItem, 'file_type' | 'mime_type' | 'original_filename'>): boolean {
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
 * Securely downloads the fee sheet (PDF or JPEG/PNG/WebP) to private cache using the
 * authenticated mobile token and opens it in Android's native viewer via temporary content:// URI.
 */
export function openFeeStructureFile(
  item: FeeStructureItem,
  token: string,
  signal?: AbortSignal,
): Promise<void> {
  return openAuthenticatedAttachment(
    feeStructureFileEndpoint(item.id),
    {
      id: item.id,
      original_filename: item.original_filename,
      mime_type: item.mime_type,
      file_size: item.file_size,
    },
    token,
    signal,
  );
}
