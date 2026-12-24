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
            notes: 'Includes hostel fee',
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

test('feeStructures service builds secure header-only image sources and fetches catalog', async () => {
  const requests = [];
  const opened = [];
  const mod = loadTsModule('src/services/feeStructures.ts', {
    './api': {
      API_BASE_URL: 'https://vaaniapp.co.in/api/v1',
      apiAuthHeaders: (t) => ({ Authorization: `Token ${t}` }),
      apiRequest: async (endpoint) => {
        requests.push(endpoint);
        return { countries: SAMPLE_CATALOG, total_countries: 2, total_institutes: 3, total_fee_structures: 4 };
      },
    },
    './noticeAttachments': {
      openAuthenticatedAttachment: async (endpoint, att, token) => {
        opened.push({ endpoint, att, token });
      },
    },
  });

  // 1. Token must strictly live in headers, NEVER in the image URI
  const imgSrc = mod.feeStructureImageSource(101, 'secret-token-xyz');
  assert.equal(imgSrc.uri, 'https://vaaniapp.co.in/api/v1/mobile/fee-structures/101/file/');
  assert.equal(imgSrc.uri.includes('secret-token-xyz'), false);
  assert.deepEqual({ ...imgSrc.headers }, { Authorization: 'Token secret-token-xyz' });

  // 2. Rejects invalid IDs
  assert.throws(() => mod.feeStructureFileEndpoint(0), /Invalid fee structure/);
  assert.throws(() => mod.feeStructureFileEndpoint(-5), /Invalid fee structure/);

  // 3. Catalog fetch encodes query filters cleanly
  await mod.fetchFeeStructureCatalog('tok', { countryId: 1, instituteId: 10, course: 'MBBS', q: 'hostel' });
  assert.equal(
    requests[0],
    '/mobile/fee-structures/?country_id=1&institute_id=10&course=MBBS&q=hostel',
  );

  // 4. openFeeStructureFile delegates to shared authenticated attachment viewer
  await mod.openFeeStructureFile(SAMPLE_CATALOG[0].institutes[0].courses[1], 'tok-pdf');
  assert.equal(opened.length, 1);
  assert.equal(opened[0].endpoint, '/mobile/fee-structures/102/file/');
  assert.equal(opened[0].att.mime_type, 'application/pdf');
  assert.equal(opened[0].token, 'tok-pdf');
});

test('searchFeeCatalog, filterInstitutesByQuery, isPdfFeeItem, and formatFileSize work accurately', () => {
  const mod = loadTsModule('src/services/feeStructures.ts', {
    './api': { API_BASE_URL: '', apiAuthHeaders: () => ({}), apiRequest: async () => ({}) },
    './noticeAttachments': { openAuthenticatedAttachment: async () => {} },
  });

  // Multi-token search across country + course
  const russiaMbbs = mod.searchFeeCatalog(SAMPLE_CATALOG, 'russia mbbs');
  assert.deepEqual(Array.from(russiaMbbs, (h) => h.fee.id), [101, 103]);

  // Search by note / city
  const hostelHits = mod.searchFeeCatalog(SAMPLE_CATALOG, 'hostel');
  assert.deepEqual(Array.from(hostelHits, (h) => h.fee.id), [101]);
  const tbilisiHits = mod.searchFeeCatalog(SAMPLE_CATALOG, 'tbilisi');
  assert.deepEqual(Array.from(tbilisiHits, (h) => h.fee.id), [201]);

  // Empty search returns []
  assert.deepEqual(Array.from(mod.searchFeeCatalog(SAMPLE_CATALOG, '   ')), []);

  // Institute filter within a country
  const filteredInst = mod.filterInstitutesByQuery(SAMPLE_CATALOG[0].institutes, 'BDS');
  assert.deepEqual(Array.from(filteredInst, (i) => i.id), [10]);

  // PDF detection & size formatting
  assert.equal(mod.isPdfFeeItem(SAMPLE_CATALOG[0].institutes[0].courses[0]), false);
  assert.equal(mod.isPdfFeeItem(SAMPLE_CATALOG[0].institutes[0].courses[1]), true);
  assert.equal(mod.formatFileSize(512), '512 B');
  assert.equal(mod.formatFileSize(420_000), '410 KB');
  assert.equal(mod.formatFileSize(1_572_864), '1.50 MB');
});

test('static check: /fee-structures is registered in _layout.tsx and linked in Caller, Counselor & Employee menus', () => {
  const root = path.join(__dirname, '..');
  const layout = fs.readFileSync(path.join(root, 'src/app/_layout.tsx'), 'utf8');
  const callerMore = fs.readFileSync(path.join(root, 'src/app/(tabs)/more.tsx'), 'utf8');
  const callerHome = fs.readFileSync(path.join(root, 'src/app/(tabs)/index.tsx'), 'utf8');
  const counselorMore = fs.readFileSync(path.join(root, 'src/app/counselor/more.tsx'), 'utf8');
  const empHome = fs.readFileSync(path.join(root, 'src/app/employee/index.tsx'), 'utf8');
  const screen = fs.readFileSync(path.join(root, 'src/app/fee-structures.tsx'), 'utf8');

  assert.match(layout, /['"]\/fee-structures['"]/);
  assert.match(layout, /<Stack\.Screen name="fee-structures"\s*\/>/);
  assert.match(callerMore, /\/fee-structures/);
  assert.match(callerHome, /\/fee-structures/);
  assert.match(counselorMore, /\/fee-structures/);
  assert.match(empHome, /\/fee-structures/);
  assert.match(screen, /KeyboardAwareContainer/);
});
