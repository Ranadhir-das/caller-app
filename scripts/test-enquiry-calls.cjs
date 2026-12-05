const assert = require('assert');
const fs = require('fs');
const path = require('path');

const root = path.resolve(__dirname, '..');

function mustExist(rel) {
  const full = path.join(root, rel);
  assert(fs.existsSync(full), `Expected file to exist: ${rel}`);
  return fs.readFileSync(full, 'utf8');
}

// 1. Verify Kotlin native CallLog incoming+missed scanner & MediaPlayer audio playback exports
const kt = mustExist('modules/recording-sync/android/src/main/java/expo/modules/recordingsync/RecordingSyncModule.kt');
for (const fn of [
  'AsyncFunction("scanAllRecentIncomingAndMissedCalls")',
  'CallLog.Calls.MISSED_TYPE',
  'CallLog.Calls.REJECTED_TYPE',
  'AsyncFunction("playAudio")',
  'AsyncFunction("pauseAudio")',
  'AsyncFunction("resumeAudio")',
  'AsyncFunction("seekAudio")',
  'AsyncFunction("stopAudio")',
  'Function("getAudioPlaybackState")',
  'releaseMediaPlayerLocked()',
]) {
  assert(kt.includes(fn), `RecordingSyncModule.kt missing: ${fn}`);
}

// 2. Verify TS native module bridge
const tsBridge = mustExist('modules/recording-sync/src/index.ts');
for (const sym of [
  'scanAllRecentIncomingAndMissedCalls',
  'playNativeAudio',
  'pauseNativeAudio',
  'resumeNativeAudio',
  'seekNativeAudio',
  'stopNativeAudio',
  'getNativeAudioPlaybackState',
]) {
  assert(tsBridge.includes(sym), `modules/recording-sync/src/index.ts missing: ${sym}`);
}

// 3. Verify Enquiry service, screens, tab navigation, dialer loop, and version bump
const service = mustExist('src/services/enquiryCalls.ts');
for (const ep of [
  '/calls/enquiries/sync/',
  '/calls/enquiries/',
  '/callback-attempt/',
  '/outcome/',
  '/status/',
  '/recording/',
]) {
  assert(service.includes(ep), `enquiryCalls.ts missing endpoint: ${ep}`);
}

const tabScreen = mustExist('src/app/(tabs)/enquiries.tsx');
assert(tabScreen.includes('syncDeviceEnquiryCalls'), 'enquiries.tsx must invoke syncDeviceEnquiryCalls');
assert(tabScreen.includes('/enquiry-details'), 'enquiries.tsx must navigate to /enquiry-details');

const detailScreen = mustExist('src/app/enquiry-details.tsx');
assert(detailScreen.includes('playNativeAudio'), 'enquiry-details.tsx must integrate native audio player');
assert(detailScreen.includes('saveEnquiryOutcome'), 'enquiry-details.tsx must save enquiry outcomes');
assert(detailScreen.includes('recordEnquiryCallbackAttempt'), 'enquiry-details.tsx must track callback attempts');

const tabsLayout = mustExist('src/app/(tabs)/_layout.tsx');
assert(tabsLayout.includes('name="enquiries"'), '(tabs)/_layout.tsx must include enquiries tab');

const rootLayout = mustExist('src/app/_layout.tsx');
assert(rootLayout.includes('name="enquiry-details"'), '_layout.tsx must register enquiry-details screen');

const dialer = mustExist('src/app/dialer.tsx');
assert(dialer.includes('params.enquiry_id'), 'dialer.tsx must support enquiry_id callback loop');

const appJson = JSON.parse(mustExist('app.json'));
assert.strictEqual(appJson.expo.version, '2.4.0', 'app.json version should be 2.4.0');
assert.strictEqual(appJson.expo.android.versionCode, 37, 'app.json android.versionCode should be 37');

console.log('PASS: All enquiry calls native, service, UI, routing, and version checks succeeded.');
