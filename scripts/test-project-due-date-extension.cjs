#!/usr/bin/env node
'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');

function loadTsModule(relPath, mocks = {}) {
  const fullPath = path.join(ROOT, relPath);
  const src = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  });
  const mod = { exports: {} };
  const customRequire = (req) => {
    if (mocks[req]) return mocks[req];
    if (req === './durationAccounting') {
      return loadTsModule('src/services/durationAccounting.ts', mocks);
    }
    throw new Error(`Unexpected require('${req}') in ${relPath}`);
  };
  const fn = new Function('exports', 'require', 'module', '__filename', '__dirname', transpiled.outputText);
  fn(mod.exports, customRequire, mod, fullPath, path.dirname(fullPath));
  return mod.exports;
}

const apiCalls = [];
const projectsMod = loadTsModule('src/services/projects.ts', {
  './api': {
    apiRequest: async (url, opts) => {
      apiCalls.push({ url, opts });
      return { ok: true, url, opts };
    },
  },
});

async function run() {
  let passed = 0;
  function test(name, fn) {
    return Promise.resolve()
      .then(fn)
      .then(() => {
        passed += 1;
        console.log(`  PASS: ${name}`);
      });
  }

  console.log('Running Mobile Project Due-Date Extension Tests...');

  await test('addDaysToIsoDate handles month and leap-year rollovers cleanly', () => {
    assert.strictEqual(projectsMod.addDaysToIsoDate('2026-11-30', 2), '2026-12-02');
    assert.strictEqual(projectsMod.addDaysToIsoDate('2026-12-30', 5), '2027-01-04');
    assert.strictEqual(projectsMod.addDaysToIsoDate('2028-02-28', 2), '2028-03-01');
  });

  await test('getMinimumExtensionDateIso enforces > currentDueDate and >= today', () => {
    // Future due date -> day after due date
    assert.strictEqual(
      projectsMod.getMinimumExtensionDateIso('2026-12-05', '2026-11-30'),
      '2026-12-06',
    );
    // Overdue due date -> today
    assert.strictEqual(
      projectsMod.getMinimumExtensionDateIso('2026-11-20', '2026-11-30'),
      '2026-11-30',
    );
    // Unset due date -> today
    assert.strictEqual(
      projectsMod.getMinimumExtensionDateIso(null, '2026-11-30'),
      '2026-11-30',
    );
  });

  await test('canProjectRequestExtension blocks terminal projects and allows active ones', () => {
    assert.strictEqual(projectsMod.canProjectRequestExtension({ status: 'ASSIGNED' }), true);
    assert.strictEqual(projectsMod.canProjectRequestExtension({ status: 'STARTED' }), true);
    assert.strictEqual(projectsMod.canProjectRequestExtension({ status: 'IN_PROGRESS' }), true);
    assert.strictEqual(projectsMod.canProjectRequestExtension({ status: 'NEEDS_CHANGES' }), true);
    assert.strictEqual(projectsMod.canProjectRequestExtension({ status: 'ON_HOLD' }), true);
    assert.strictEqual(projectsMod.canProjectRequestExtension({ status: 'COMPLETED' }), false);
    assert.strictEqual(projectsMod.canProjectRequestExtension({ status: 'CANCELLED' }), false);
    assert.strictEqual(
      projectsMod.canProjectRequestExtension({ status: 'IN_PROGRESS', can_request_due_date_extension: false }),
      false,
    );
  });

  await test('validateDueDateExtensionInput enforces all date and reason rules', () => {
    const todayIso = '2026-11-30';
    // Invalid date
    assert.strictEqual(
      projectsMod.validateDueDateExtensionInput({
        currentDueDate: '2026-12-05',
        requestedDueDate: 'invalid',
        reason: 'Valid reason',
        todayIso,
      }).valid,
      false,
    );
    // Past date
    assert.strictEqual(
      projectsMod.validateDueDateExtensionInput({
        currentDueDate: '2026-11-25',
        requestedDueDate: '2026-11-29',
        reason: 'Valid reason',
        todayIso,
      }).valid,
      false,
    );
    // Same as current due date
    assert.strictEqual(
      projectsMod.validateDueDateExtensionInput({
        currentDueDate: '2026-12-05',
        requestedDueDate: '2026-12-05',
        reason: 'Same date',
        todayIso,
      }).valid,
      false,
    );
    // Empty reason
    assert.strictEqual(
      projectsMod.validateDueDateExtensionInput({
        currentDueDate: '2026-12-05',
        requestedDueDate: '2026-12-10',
        reason: '   ',
        todayIso,
      }).valid,
      false,
    );
    // Over 500 chars
    assert.strictEqual(
      projectsMod.validateDueDateExtensionInput({
        currentDueDate: '2026-12-05',
        requestedDueDate: '2026-12-10',
        reason: 'x'.repeat(501),
        todayIso,
      }).valid,
      false,
    );
    // Valid future extension
    assert.strictEqual(
      projectsMod.validateDueDateExtensionInput({
        currentDueDate: '2026-12-05',
        requestedDueDate: '2026-12-10',
        reason: 'Extra QA pass required for video export.',
        todayIso,
      }).valid,
      true,
    );
    // Valid overdue project requesting today
    assert.strictEqual(
      projectsMod.validateDueDateExtensionInput({
        currentDueDate: '2026-11-25',
        requestedDueDate: '2026-11-30',
        reason: 'Delivering today after asset fix.',
        todayIso,
      }).valid,
      true,
    );
  });

  await test('API helper functions hit exact expected backend endpoints and methods', async () => {
    apiCalls.length = 0;
    await projectsMod.requestProjectDueDateExtension('tok123', 42, {
      requested_due_date: '2026-12-15',
      reason: 'Need extra render time',
    });
    await projectsMod.cancelProjectDueDateExtension('tok123', 42, 7);
    await projectsMod.reviewProjectDueDateExtension('tok123', 42, 7, {
      action: 'APPROVE',
      approved_due_date: '2026-12-12',
      review_note: 'Adjusted to Friday',
    });
    await projectsMod.adjustProjectDueDate('tok123', 42, {
      due_date: '2026-12-20',
      reason: 'Client rescheduled launch',
    });

    assert.strictEqual(apiCalls.length, 4);
    assert.strictEqual(apiCalls[0].url, '/mobile/employee/projects/42/due-date-requests/');
    assert.strictEqual(apiCalls[0].opts.method, 'POST');
    assert.strictEqual(apiCalls[1].url, '/mobile/employee/projects/42/due-date-requests/7/');
    assert.strictEqual(apiCalls[1].opts.method, 'DELETE');
    assert.strictEqual(apiCalls[2].url, '/mobile/employee/projects/42/due-date-requests/7/review/');
    assert.strictEqual(apiCalls[2].opts.method, 'POST');
    assert.strictEqual(apiCalls[2].opts.body.approved_due_date, '2026-12-12');
    assert.strictEqual(apiCalls[3].url, '/mobile/employee/projects/42/adjust-due-date/');
    assert.strictEqual(apiCalls[3].opts.method, 'POST');
  });

  await test('UI screens and components wire RequestDueDateExtensionModal across all IT/Video Editor touchpoints', () => {
    const projectsIndex = fs.readFileSync(path.join(ROOT, 'src/app/projects/index.tsx'), 'utf8');
    const projectsDetail = fs.readFileSync(path.join(ROOT, 'src/app/projects/details.tsx'), 'utf8');
    const workScreen = fs.readFileSync(path.join(ROOT, 'src/app/employee/work.tsx'), 'utf8');
    const entryCard = fs.readFileSync(path.join(ROOT, 'src/components/employee/ProjectWorkEntryCard.tsx'), 'utf8');

    assert.ok(projectsIndex.includes('RequestDueDateExtensionModal'), 'projects/index.tsx mounts extension modal');
    assert.ok(projectsIndex.includes('Request Due Date Extension'), 'projects/index.tsx renders extend button');
    assert.ok(projectsDetail.includes('RequestDueDateExtensionModal'), 'projects/details.tsx mounts extension modal');
    assert.ok(projectsDetail.includes('AdminDueDateModal'), 'projects/details.tsx mounts admin due-date modal');
    assert.ok(projectsDetail.includes('Due Date & Extensions'), 'projects/details.tsx renders Due Date & Extensions section');
    assert.ok(workScreen.includes('RequestDueDateExtensionModal'), 'employee/work.tsx mounts extension modal');
    assert.ok(workScreen.includes('My Active Projects & Due Dates'), 'employee/work.tsx renders active projects due-date strip');
    assert.ok(workScreen.includes('onRequestExtendDueDate'), 'employee/work.tsx wires extend callback into entry cards');
    assert.ok(entryCard.includes('onRequestExtendDueDate'), 'ProjectWorkEntryCard supports inline extend callback');
    assert.ok(entryCard.includes('Extend Due Date'), 'ProjectWorkEntryCard renders inline extend due date action');
  });

  console.log(`\nALL ${passed} MOBILE DUE-DATE EXTENSION TESTS PASSED.`);
}

run().catch((err) => {
  console.error('TEST FAILURE:', err);
  process.exit(1);
});
