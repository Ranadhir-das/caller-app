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
    setTimeout,
    clearTimeout,
  });
  return moduleObj.exports;
}

test('filterSelectableWorkReportProjects excludes COMPLETED projects for IT and Video Editor', () => {
  const requests = [];
  const projectsMod = loadTsModule('src/services/projects.ts', {
    './api': {
      apiRequest: async (endpoint) => {
        requests.push(endpoint);
        return { projects: [] };
      },
    },
    './durationAccounting': {
      convertHoursMinutesToTotalMinutes: () => 0,
      formatMinutesToDuration: () => '0m',
    },
  });

  const mixed = [
    { id: 1, title: 'Project quotation system', status: 'PENDING_REVIEW' },
    { id: 2, title: 'Chiguru digital marketing', status: 'STARTED' },
    { id: 3, title: 'Innovation-crm', status: 'COMPLETED' },
    { id: 4, title: 'Legacy Completed', status: 'completed' },
    { id: 5, title: 'Vaani App', status: 'IN_PROGRESS' },
    { id: 6, title: 'Promo Reel Edit', status: 'ASSIGNED' },
    { id: 7, title: 'Needs Fixes', status: 'NEEDS_CHANGES' },
  ];

  const selectable = projectsMod.filterSelectableWorkReportProjects(mixed);
  assert.deepEqual(
    selectable.map((p) => p.id),
    [1, 2, 5, 6, 7],
  );
  assert.equal(selectable.some((p) => String(p.status).toUpperCase() === 'COMPLETED'), false);

  return projectsMod.getProjects('tok', { forWorkReport: true }).then(() => {
    assert.equal(requests[0], '/mobile/employee/projects/?for_work_report=1');
  });
});

test('KeyboardAwareContainer pure geometry prevents overlap and avoids Android double-padding', () => {
  const reactMock = {
    createContext: (def) => ({ Provider: () => null, _default: def }),
    forwardRef: (fn) => fn,
    useCallback: (fn) => fn,
    useContext: () => ({}),
    useEffect: () => {},
    useImperativeHandle: () => {},
    useMemo: (fn) => fn(),
    useRef: (v) => ({ current: v }),
    useState: (v) => [v, () => {}],
  };
  const rnMock = {
    Dimensions: { get: () => ({ width: 390, height: 844 }) },
    Keyboard: { addListener: () => ({ remove() {} }) },
    KeyboardAvoidingView: () => null,
    Platform: { OS: 'android' },
    ScrollView: () => null,
    StyleSheet: { flatten: (s) => s || {} },
    TextInput: { State: { currentlyFocusedInput: () => null } },
    View: () => null,
  };

  const kac = loadTsModule('src/components/KeyboardAwareContainer.tsx', {
    react: reactMock,
    'react-native': rnMock,
  });

  // 1. Keyboard hidden -> zero overlap & zero bottom padding
  const hidden = kac.computeKeyboardLayoutMetrics({
    viewportTop: 80,
    viewportHeight: 764,
    keyboardScreenY: null,
    keyboardHeight: 0,
    extraScrollHeight: 44,
  });
  assert.equal(hidden.overlap, 0);
  assert.equal(hidden.bottomPadding, 0);
  assert.equal(hidden.availableHeight, 764);

  // 2. Android edge-to-edge (unresized viewport extending behind keyboard)
  // Viewport [80..844], keyboard top at 544 (height 300)
  const edgeToEdge = kac.computeKeyboardLayoutMetrics({
    viewportTop: 80,
    viewportHeight: 764,
    keyboardScreenY: 544,
    keyboardHeight: 300,
    extraScrollHeight: 44,
  });
  assert.equal(edgeToEdge.overlap, 300);
  assert.equal(edgeToEdge.visibleBottom, 544);
  assert.equal(edgeToEdge.availableHeight, 464);
  assert.equal(edgeToEdge.bottomPadding, 344);

  // 3. Android adjustResize (viewport already shrunk above keyboard: [80..544])
  const resized = kac.computeKeyboardLayoutMetrics({
    viewportTop: 80,
    viewportHeight: 464,
    keyboardScreenY: 544,
    keyboardHeight: 300,
    extraScrollHeight: 44,
  });
  assert.equal(resized.overlap, 0);
  assert.equal(resized.visibleBottom, 544);
  assert.equal(resized.bottomPadding, 44);

  // 4. Bottom Notes field hidden behind keyboard must scroll up clearly above keyboard + cushion
  // Notes box sits at [480..600], visibleBottom=544, extraScrollHeight=44 -> safeBottom=500 -> delta=+100
  const deltaHidden = kac.computeScrollDeltaForInput(480, 120, 80, 544, 44);
  assert.equal(deltaHidden, 100);

  // 5. Already-visible Notes box [220..340] needs zero scroll
  const deltaVisible = kac.computeScrollDeltaForInput(220, 120, 80, 544, 44);
  assert.equal(deltaVisible, 0);

  // 6. Clipped above viewport top [40..160] with viewportTop=80 -> scrolls down (-60)
  const deltaClippedTop = kac.computeScrollDeltaForInput(40, 120, 80, 544, 44);
  assert.equal(deltaClippedTop, -60);
});

test('static audit: zero screens or input modals rely on broken Android no-op KeyboardAvoidingView', () => {
  const root = path.join(__dirname, '..', 'src');
  const violations = [];

  function walk(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.name.endsWith('.tsx')) {
        const rel = path.relative(path.join(__dirname, '..'), full).replace(/\\/g, '/');
        const content = fs.readFileSync(full, 'utf8');
        // Exclude chat.tsx and WhatsAppModal.tsx which pair iOS KAV with explicit Android keyboardHeight padding
        if (rel === 'src/app/chat.tsx' || rel === 'src/components/WhatsAppModal.tsx') continue;
        if (/behavior=\{\s*Platform\.OS\s*===\s*['"]ios['"]\s*\?\s*['"]padding['"]\s*:\s*undefined\s*\}/.test(content)) {
          violations.push(rel);
        }
      }
    }
  }
  walk(root);
  assert.deepEqual(violations, [], `Found Android no-op KeyboardAvoidingView in: ${violations.join(', ')}`);
});
