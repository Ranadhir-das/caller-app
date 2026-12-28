const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function loadTsModule(relPath, mocks = {}) {
  const fullPath = path.join(__dirname, '..', relPath);
  const compiled = ts.transpileModule(fs.readFileSync(fullPath, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.React,
    },
  }).outputText;
  const exports = {};
  const moduleObj = { exports };
  vm.runInNewContext(compiled, {
    exports,
    module: moduleObj,
    require: (name) => {
      if (name in mocks) return mocks[name];
      throw new Error(`Unexpected require: ${name}`);
    },
    URLSearchParams,
    console,
  });
  return moduleObj.exports;
}

const SAMPLE_CATALOG = [
  {
    id: 1,
    name: 'Russia',
    code: 'RU',
    sort_order: 0,
    institute_count: 2,
    fee_count: 3,
    institutes: [
      {
        id: 10,
        country_id: 1,
        name: 'Kazan Federal University',
        city: 'Kazan',
        fee_count: 2,
        courses: [
          {
            id: 101,
            institute_id: 10,
            institute_name: 'Kazan Federal University',
            institute_city: 'Kazan',
            country_id: 1,
            country_name: 'Russia',
            course_name: 'MBBS',
            academic_year: '2026-27',
            title: '6-Year MBBS Chart',
            notes: 'Internal caller note: do not leak',
            original_filename: 'kazan-mbbs.jpg',
            mime_type: 'image/jpeg',
            file_type: 'image',
            file_size: 420_000,
            file_endpoint: '/mobile/fee-structures/101/file/',
            updated_at: '2026-12-24T10:00:00Z',
          },
          {
            id: 102,
            institute_id: 10,
            institute_name: 'Kazan Federal University',
            institute_city: 'Kazan',
            country_id: 1,
            country_name: 'Russia',
            course_name: 'BDS',
            academic_year: '2026-27',
            title: '',
            notes: '',
            original_filename: 'kazan-bds.pdf',
            mime_type: 'application/pdf',
            file_type: 'pdf',
            file_size: 1_572_864,
            file_endpoint: '/mobile/fee-structures/102/file/',
            updated_at: '2026-12-24T10:00:00Z',
          },
        ],
      },
      {
        id: 11,
        country_id: 1,
        name: 'Crimea Federal University',
        city: 'Simferopol',
        fee_count: 1,
        courses: [
          {
            id: 103,
            institute_id: 11,
            institute_name: 'Crimea Federal University',
            institute_city: 'Simferopol',
            country_id: 1,
            country_name: 'Russia',
            course_name: 'MBBS',
            academic_year: '2026',
            title: '',
            notes: 'Installment available',
            original_filename: 'crimea-mbbs.pdf',
            mime_type: 'application/pdf',
            file_type: 'pdf',
            file_size: 812_000,
            file_endpoint: '/mobile/fee-structures/103/file/',
            updated_at: '2026-12-24T10:00:00Z',
          },
        ],
      },
    ],
  },
  {
    id: 2,
    name: 'Georgia',
    code: 'GE',
    sort_order: 1,
    institute_count: 1,
    fee_count: 1,
    institutes: [
      {
        id: 20,
        country_id: 2,
        name: 'Tbilisi State Medical University',
        city: 'Tbilisi',
        fee_count: 1,
        courses: [
          {
            id: 201,
            institute_id: 20,
            institute_name: 'Tbilisi State Medical University',
            institute_city: 'Tbilisi',
            country_id: 2,
            country_name: 'Georgia',
            course_name: 'MD / MBBS',
            academic_year: '2026-27',
            title: 'English Medium MD',
            notes: 'Scholarship applicable',
            original_filename: 'tsmu.jpg',
            mime_type: 'image/jpeg',
            file_type: 'image',
            file_size: 512,
            file_endpoint: '/mobile/fee-structures/201/file/',
            updated_at: '2026-12-24T10:00:00Z',
          },
        ],
      },
    ],
  },
];

function createBaseMocks(overrides = {}) {
  const files = new Map();
  const downloads = [];
  const nativeCalls = [];

  const nativeMod = {
    renderPdfPages: async (fileUri, maxWidthPx, maxPages) => {
      nativeCalls.push({ fn: 'renderPdfPages', fileUri, maxWidthPx, maxPages });
      return {
        pageCount: 2,
        renderedCount: 2,
        pages: [
          { pageNumber: 1, uri: 'file:///cache/fee-structures/p1.jpg', width: 1200, height: 1700 },
          { pageNumber: 2, uri: 'file:///cache/fee-structures/p2.jpg', width: 1200, height: 1700 },
        ],
      };
    },
    shareFile: async (fileUri, mimeType, subject, text, chooserTitle) => {
      nativeCalls.push({ fn: 'shareFile', fileUri, mimeType, subject, text, chooserTitle });
      return true;
    },
    openFile: async (fileUri, mimeType) => {
      nativeCalls.push({ fn: 'openFile', fileUri, mimeType });
      return true;
    },
  };

  const fsMock = {
    cacheDirectory: 'file:///cache/',
    getInfoAsync: async (uri) => {
      if (files.has(uri)) return { exists: true, isDirectory: false, size: files.get(uri) };
      return { exists: false, isDirectory: false, size: 0 };
    },
    makeDirectoryAsync: async () => {},
    deleteAsync: async (uri) => {
      files.delete(uri);
    },
    moveAsync: async ({ from, to }) => {
      files.set(to, files.get(from) || 100);
      files.delete(from);
    },
    readDirectoryAsync: async () => [],
    getContentUriAsync: async (uri) => `content://com.vaani.caller/${encodeURIComponent(uri)}`,
  };

  return {
    files,
    downloads,
    nativeCalls,
    mocks: {
      'react-native': {
        Platform: { OS: 'android' },
        Share: { share: async () => ({}) },
      },
      'expo-modules-core': {
        requireOptionalNativeModule: (name) => (name === 'FeeDocTools' ? nativeMod : null),
      },
      'expo-file-system/legacy': fsMock,
      './api': {
        API_BASE_URL: 'https://vaaniapp.co.in/api/v1',
        apiAuthHeaders: (t) => ({ Authorization: `Token ${t}` }),
        apiDownloadFile: async (endpoint, dest, token) => {
          downloads.push({ endpoint, dest, token });
          files.set(dest, 246966);
          return {
            status: 200,
            mimeType: endpoint.includes('/102/') ? 'application/pdf' : 'image/jpeg',
            headers: {},
          };
        },
        apiRequest: async (endpoint) => ({
          countries: SAMPLE_CATALOG,
          total_countries: 2,
          total_institutes: 3,
          total_fee_structures: 4,
          _endpoint: endpoint,
        }),
      },
      './noticeAttachments': {
        openAuthenticatedAttachment: async () => {},
        safeAttachmentFilename: (name) => name,
      },
      ...overrides,
    },
  };
}

test('feeStructures downloads once to local cache, renders PDF pages, and shares via native Android chooser', async () => {
  const ctx = createBaseMocks();
  const mod = loadTsModule('src/services/feeStructures.ts', ctx.mocks);

  // 1. Token stays strictly in headers
  const imgSrc = mod.feeStructureImageSource(101, 'secret-token-xyz');
  assert.equal(imgSrc.uri, 'https://vaaniapp.co.in/api/v1/mobile/fee-structures/101/file/');
  assert.equal(imgSrc.uri.includes('secret-token-xyz'), false);
  assert.deepEqual({ ...imgSrc.headers }, { Authorization: 'Token secret-token-xyz' });

  // 2. Local cache download runs once & reuses cached file on second call
  const imgItem = SAMPLE_CATALOG[0].institutes[0].courses[0];
  const local1 = await mod.ensureFeeStructureLocalFile(imgItem, 'tok-123');
  const local2 = await mod.ensureFeeStructureLocalFile(imgItem, 'tok-123');
  assert.equal(local1, local2);
  assert.equal(ctx.downloads.length, 1);
  assert.equal(ctx.downloads[0].endpoint, '/mobile/fee-structures/101/file/');
  assert.equal(ctx.downloads[0].token, 'tok-123');
  assert.match(local1, /^file:\/\/\/cache\/fee-structures\/fee-101-420000-/);

  // 3. Native share passes cached file URI + clean student-facing caption (without internal notes)
  await mod.shareFeeStructureFile(imgItem, 'tok-123', local1);
  const shareCall = ctx.nativeCalls.find((c) => c.fn === 'shareFile');
  assert.ok(shareCall);
  assert.equal(shareCall.fileUri, local1);
  assert.equal(shareCall.mimeType, 'image/jpeg');
  assert.equal(shareCall.chooserTitle, 'Share Fee Structure');
  assert.match(shareCall.text, /Kazan Federal University — MBBS \(2026-27\) Fee Structure/);
  assert.equal(shareCall.text.includes('do not leak'), false);

  // 4. Native PDF page rendering returns structured page metadata
  const pdfItem = SAMPLE_CATALOG[0].institutes[0].courses[1];
  const localPdf = await mod.ensureFeeStructureLocalFile(pdfItem, 'tok-123');
  const rendered = await mod.renderCachedPdfPages(localPdf, 1200, 15);
  assert.equal(rendered.pageCount, 2);
  assert.equal(rendered.pages.length, 2);

  // 5. External open reuses native FeeDocTools.openFile cleanly
  await mod.openFeeStructureFile(pdfItem, 'tok-123', localPdf);
  const openCall = ctx.nativeCalls.find((c) => c.fn === 'openFile');
  assert.ok(openCall);
  assert.equal(openCall.fileUri, localPdf);
  assert.equal(openCall.mimeType, 'application/pdf');
});

test('computeResponsiveMediaHeight, buildFeeShareText, searchFeeCatalog, and cache keys behave accurately', () => {
  const ctx = createBaseMocks();
  const mod = loadTsModule('src/services/feeStructures.ts', ctx.mocks);

  // Portrait WhatsApp fee chart (800x1600) in 330dp width -> 660dp full natural aspect height
  assert.equal(mod.computeResponsiveMediaHeight(800, 1600, 330), 660);
  // Landscape image (1600x800) in 360dp width -> 180dp
  assert.equal(mod.computeResponsiveMediaHeight(1600, 800, 360), 180);
  // Missing dimensions falls back cleanly
  assert.equal(mod.computeResponsiveMediaHeight(0, 0, 320), 400);

  // Cache key changes whenever updated_at or file_size changes
  const itemA = SAMPLE_CATALOG[0].institutes[0].courses[0];
  const key1 = mod.feeCacheVersionKey(itemA);
  const key2 = mod.feeCacheVersionKey({ ...itemA, updated_at: '2026-12-28T10:00:00Z' });
  assert.notEqual(key1, key2);

  // Multi-token search across country + course
  const russiaMbbs = mod.searchFeeCatalog(SAMPLE_CATALOG, 'russia mbbs');
  assert.deepEqual(Array.from(russiaMbbs, (h) => h.fee.id), [101, 103]);
  const tbilisiHits = mod.searchFeeCatalog(SAMPLE_CATALOG, 'tbilisi');
  assert.deepEqual(Array.from(tbilisiHits, (h) => h.fee.id), [201]);
  assert.deepEqual(Array.from(mod.searchFeeCatalog(SAMPLE_CATALOG, '   ')), []);

  // Institute filter, PDF detection & size formatting
  const filteredInst = mod.filterInstitutesByQuery(SAMPLE_CATALOG[0].institutes, 'BDS');
  assert.deepEqual(Array.from(filteredInst, (i) => i.id), [10]);
  assert.equal(mod.isPdfFeeItem(SAMPLE_CATALOG[0].institutes[0].courses[0]), false);
  assert.equal(mod.isPdfFeeItem(SAMPLE_CATALOG[0].institutes[0].courses[1]), true);
  assert.equal(mod.formatFileSize(512), '512 B');
  assert.equal(mod.formatFileSize(420_000), '410 KB');
  assert.equal(mod.formatFileSize(1_572_864), '1.50 MB');
});

test('static audit: fee-structures.tsx uses responsive layout, local file previews, native PDF pages, and Share', () => {
  const root = path.join(__dirname, '..');
  const layout = fs.readFileSync(path.join(root, 'src/app/_layout.tsx'), 'utf8');
  const callerMore = fs.readFileSync(path.join(root, 'src/app/(tabs)/more.tsx'), 'utf8');
  const callerHome = fs.readFileSync(path.join(root, 'src/app/(tabs)/index.tsx'), 'utf8');
  const counselorMore = fs.readFileSync(path.join(root, 'src/app/counselor/more.tsx'), 'utf8');
  const empHome = fs.readFileSync(path.join(root, 'src/app/employee/index.tsx'), 'utf8');
  const screen = fs.readFileSync(path.join(root, 'src/app/fee-structures.tsx'), 'utf8');
  const nativeKt = fs.readFileSync(
    path.join(root, 'modules/fee-doc-tools/android/src/main/java/expo/modules/feedoctools/FeeDocToolsModule.kt'),
    'utf8',
  );

  assert.match(layout, /['"]\/fee-structures['"]/);
  assert.match(layout, /<Stack\.Screen name="fee-structures"\s*\/>/);
  assert.match(layout, /canAccessFeeStructures\(user\)/);
  assert.match(callerMore, /\/fee-structures/);
  assert.match(callerHome, /\/fee-structures/);
  assert.match(counselorMore, /\/fee-structures/);
  assert.match(empHome, /canAccessFeeStructures\(user\)/);
  assert.match(empHome, /\/fee-structures/);

  // Role capability check: IT and Video Editor must NOT see Fee Structures
  const capMod = loadTsModule('src/services/capabilities.ts');
  assert.equal(capMod.canAccessFeeStructures({ role: 'IT' }), false);
  assert.equal(capMod.canAccessFeeStructures({ role: 'it' }), false);
  assert.equal(capMod.canAccessFeeStructures({ role: 'VIDEO_EDITOR' }), false);
  assert.equal(capMod.canAccessFeeStructures({ role: 'video_editor' }), false);
  assert.equal(capMod.canAccessFeeStructures(null), false);
  assert.equal(capMod.canAccessFeeStructures({ role: 'CALLER' }), true);
  assert.equal(capMod.canAccessFeeStructures({ role: 'COUNSELOR' }), true);
  assert.equal(capMod.canAccessFeeStructures({ role: 'ADMIN' }), true);
  assert.equal(capMod.canAccessFeeStructures({ role: 'SUPER_ADMIN' }), true);
  assert.equal(capMod.canAccessFeeStructures({ role: 'MANAGER' }), true);

  // Responsive + local preview + PDF rendering + Share checks
  assert.match(screen, /useWindowDimensions/);
  assert.match(screen, /KeyboardAwareContainer/);
  assert.match(screen, /ensureFeeStructureLocalFile/);
  assert.match(screen, /renderCachedPdfPages/);
  assert.match(screen, /shareFeeStructureFile/);
  // Must NOT use remote Fresco header-based Image loading directly in the screen
  assert.doesNotMatch(screen, /feeStructureImageSource\(/);

  // Native module verifies FileProvider + PdfRenderer + ACTION_SEND chooser
  assert.match(nativeKt, /PdfRenderer/);
  assert.match(nativeKt, /Intent\.ACTION_SEND/);
  assert.match(nativeKt, /Intent\.createChooser/);
  assert.match(nativeKt, /FLAG_GRANT_READ_URI_PERMISSION/);
});
