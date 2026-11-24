/**
 * Automated verification suite for the 4 urgent Vaani mobile updates:
 * 1. Caller visibility into counselor progress, statuses (PENDING / CONTACTED / CONTACTED_BY_MESSAGE),
 *    admission requests, and counselor notes + updated counselor-note.tsx copy.
 * 2. Employee Workspace Attendance section: Shift Start IN TIME, Shift End OUT TIME,
 *    TOTAL HOURS according to start & end of shift, and All-Months + Monthly breakdown
 *    (Attendance/Present, Absent, Holiday, Sunday, Leave).
 * 3. Work Report Reminder notification routing (/employee/work) & 7h 45m live threshold trigger.
 * 4. Responsive Notice page (notices.tsx & AdminWebView.tsx) preventing mobile title clipping.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');

function readSrc(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function loadTsModule(relPath, mocks = {}) {
  const fullPath = path.join(ROOT, relPath);
  const source = fs.readFileSync(fullPath, 'utf8');
  const transpiled = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
    fileName: fullPath,
  }).outputText;

  const moduleObj = { exports: {} };
  const sandbox = {
    module: moduleObj,
    exports: moduleObj.exports,
    require: (id) => {
      if (id in mocks) return mocks[id];
      throw new Error(`Unexpected require('${id}') in ${relPath}`);
    },
    console,
  };
  vm.runInNewContext(transpiled, sandbox, { filename: fullPath });
  return moduleObj.exports;
}

let passed = 0;
function check(name, fn) {
  fn();
  passed += 1;
  console.log(`  PASS: ${name}`);
}

console.log('Running Vaani Urgent 4-Feature Mobile Verification Suite...');

// ---------------------------------------------------------------------------
// 1. Feature 1 — Counselor Progress & Notes Visibility for Callers
// ---------------------------------------------------------------------------
check('counselor-note.tsx updates misleading privacy text to reflect caller visibility', () => {
  const noteScreen = readSrc('src/app/counselor-note.tsx');
  assert.ok(
    noteScreen.includes('Visible to you, the assigned caller, and management.'),
    'Expected updated visibility subtitle on counselor-note.tsx',
  );
  assert.ok(
    !noteScreen.includes('Callers and other counselors cannot see them'),
    'Old misleading text claiming callers cannot see notes must be removed',
  );
  assert.ok(
    noteScreen.includes('Other counselors and unassigned callers cannot see them.'),
    'Expected accurate privacy boundary text on counselor-note.tsx',
  );
});

check('lead-details.tsx loads counselor state across all lead statuses and renders progress & notes', () => {
  const leadDetails = readSrc('src/app/lead-details.tsx');
  assert.ok(
    !leadDetails.includes("leadStatus !== 'interested'"),
    'lead-details.tsx must not restrict counselorApi.leadState only to interested status',
  );
  assert.ok(leadDetails.includes('Counselling Progress &amp; Notes'));
  assert.ok(leadDetails.includes('CONTACTED_BY_MESSAGE'));
  assert.ok(leadDetails.includes('Contacted via Message'));
  assert.ok(leadDetails.includes('Contacted by Call'));
  assert.ok(leadDetails.includes('counselor_notes'));
  assert.ok(leadDetails.includes('ADMISSION PROGRESS'));
});

check('(tabs)/leads.tsx exposes With Counselor filter and counselorProgress badges', () => {
  const leadsTab = readSrc('src/app/(tabs)/leads.tsx');
  const leadCtx = readSrc('src/context/LeadContext.tsx');
  assert.ok(leadsTab.includes("'counselor_forwarded'"));
  assert.ok(leadsTab.includes('With Counselor'));
  assert.ok(leadsTab.includes('item.counselorProgress'));
  assert.ok(leadsTab.includes('Contacted via Message'));
  assert.ok(leadCtx.includes('counselorProgress: lead.counselor_progress ?? null'));
});

// ---------------------------------------------------------------------------
// 2. Feature 2 — Employee Attendance Shift Start/End, Total Hours & All-Months Summary
// ---------------------------------------------------------------------------
check('employee/attendance.tsx displays Shift Start IN TIME, Shift End OUT TIME, TOTAL HOURS & All-Months breakdown', () => {
  const attScreen = readSrc('src/app/employee/attendance.tsx');
  assert.ok(attScreen.includes('IN TIME'));
  assert.ok(attScreen.includes('Shift Start'));
  assert.ok(attScreen.includes('OUT TIME'));
  assert.ok(attScreen.includes('Shift End'));
  assert.ok(attScreen.includes('TOTAL HOURS'));
  assert.ok(attScreen.includes('All Months'));
  assert.ok(attScreen.includes('Month-Wise Attendance History'));
  assert.ok(attScreen.includes('Attendance'));
  assert.ok(attScreen.includes('Absent'));
  assert.ok(attScreen.includes('Holiday'));
  assert.ok(attScreen.includes('Sunday'));
  assert.ok(attScreen.includes('Leave'));
  assert.ok(
    !attScreen.includes("photo('IN')") && !attScreen.includes("photo('OUT')"),
    'Deprecated 410 photo check-in/out buttons must not be rendered on attendance.tsx',
  );
  // Responsive layout safeguards preventing button/header/KPI overflow on narrow phones
  assert.ok(attScreen.includes('useWindowDimensions'), 'Expected responsive dimension hooks');
  assert.ok(attScreen.includes('summaryHeading'), 'Expected flexShrink/minWidth on summary title');
  assert.ok(attScreen.includes('kpiRow'), 'Expected equal-width row grid for KPI tiles');
  assert.ok(attScreen.includes('adjustsFontSizeToFit'), 'Expected auto-fitting single-line metrics/buttons');
  assert.ok(!attScreen.includes('Manage / End Shift'), 'Overly wide Manage / End Shift label must be replaced with Manage Shift');
});

// ---------------------------------------------------------------------------
// 3. Feature 3 — 7h 45m Work Report Reminder Notification Routing & Live Trigger
// ---------------------------------------------------------------------------
check('notificationRouting.ts routes WORK_REPORT_REMINDER to /employee/work for all employees', () => {
  const routing = loadTsModule('src/services/notificationRouting.ts');

  const targetWork = routing.websiteLeadNotificationTarget(
    { type: 'WORK_REPORT_REMINDER', reminder_type: 'WORK_REPORT', target_date: '2026-11-24' },
    false, // non-caller employee (e.g. IT / Video Editor / Counselor)
    true,  // authenticatedEmployee
    false,
    false,
  );
  assert.ok(targetWork);
  assert.equal(targetWork.pathname, '/employee/work');

  const targetLegacyAlias = routing.websiteLeadNotificationTarget(
    { type: 'ATTENDANCE_REMINDER', reminder_type: 'WORK_REPORT', target_date: '2026-11-24' },
    true,
    true,
    false,
    false,
  );
  assert.ok(targetLegacyAlias);
  assert.equal(targetLegacyAlias.pathname, '/employee/work');

  const targetShift = routing.websiteLeadNotificationTarget(
    { type: 'ATTENDANCE_REMINDER', reminder_type: 'LOGIN', target_date: '2026-11-24' },
    false,
    true,
    false,
    false,
  );
  assert.ok(targetShift);
  assert.equal(targetShift.pathname, '/employee/attendance');
});

check('ActivityContext.tsx triggers authoritative server check at 7h 45m (27,900s) net work time', () => {
  const actCtx = readSrc('src/context/ActivityContext.tsx');
  assert.ok(actCtx.includes('7 * 3600 + 45 * 60'));
  assert.ok(actCtx.includes('workReportThresholdPingRef'));
});

// ---------------------------------------------------------------------------
// 4. Feature 4 — Responsive Notice Page (notices.tsx & AdminWebView.tsx)
// ---------------------------------------------------------------------------
check('notices.tsx and AdminWebView.tsx prevent mobile notice title clipping/squeezing', () => {
  const noticesScreen = readSrc('src/app/notices.tsx');
  const adminWebView = readSrc('src/components/AdminWebView.tsx');

  // Native notices.tsx checks: cardHeader uses column layout so cardTitle gets 100% width
  assert.ok(noticesScreen.includes('flexDirection: "column"'));
  assert.ok(noticesScreen.includes('width: "100%"'));
  assert.ok(noticesScreen.includes('maxWidth: "100%"'));
  assert.ok(!noticesScreen.includes('cardTitle: { flex: 1, fontSize: 15'));

  // AdminWebView CSS checks: .notice-title-group h2 and .notice-audience-badge wrap cleanly
  assert.ok(adminWebView.includes('.notice-title-group h2'));
  assert.ok(adminWebView.includes('overflow-wrap: anywhere !important;'));
  assert.ok(adminWebView.includes('.notice-audience-badge'));
  assert.ok(adminWebView.includes('white-space: normal !important;'));
});

console.log(`\nAll ${passed}/${passed} Vaani Urgent 4-Feature mobile checks passed!`);
