/**
 * Automated verification suite for Vaani Multi-Brand Call Recording Auto-Sync:
 * - Samsung, Oppo/Realme/OnePlus (ODialer), Xiaomi/Redmi/Poco, Vivo/iQOO & generic matching
 * - Duplicate fingerprint prevention & sibling-call collision safety
 * - Multi-format staged upload & server-transcode size confirmation
 * - Zero-lag calling policy (legacy MIC recorder remains disabled)
 */
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const ROOT = path.resolve(__dirname, '..');

function loadTs(relPath, mocks = {}) {
  const full = path.join(ROOT, relPath);
  const src = fs.readFileSync(full, 'utf8');
  const transpiled = ts.transpileModule(src, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
    fileName: full,
  }).outputText;
  const mod = { exports: {} };
  vm.runInNewContext(
    transpiled,
    {
      module: mod,
      exports: mod.exports,
      require: (id) => {
        if (id in mocks) return mocks[id];
        throw new Error(`Unexpected require('${id}') in ${relPath}`);
      },
      console,
      Date,
      Set,
      Map,
      Math,
      Number,
      String,
      Array,
      Object,
      RegExp,
      Error,
      Promise,
      setTimeout,
      clearTimeout,
      AbortController,
      FormData: class {
        parts = [];
        append(k, v) { this.parts.push([k, v]); }
      },
    },
    { filename: full }
  );
  return mod.exports;
}

const matcher = loadTs('src/services/recordingMatcher.ts');

test('matches Samsung One UI recording by phone number and timestamp', () => {
  const started = new Date(2026, 10, 25, 11, 20, 0);
  const ended = new Date(2026, 10, 25, 11, 21, 30);
  const call = {
    callId: 101,
    phone: '+91 98765 43210',
    leadName: 'Priya Sharma',
    startedAt: started.toISOString(),
    endedAt: ended.toISOString(),
    durationSeconds: 90,
  };
  const candidates = [
    {
      uri: 'content://tree/doc/samsung1',
      name: 'Call recording 9876543210_261125_112002.m4a',
      size: 650000,
      lastModified: ended.getTime() + 2000,
      mimeType: 'audio/mp4',
      durationMs: 88000,
    },
  ];
  const match = matcher.findBestRecordingForCall(call, candidates, new Set());
  assert.ok(match);
  assert.equal(match.file.uri, 'content://tree/doc/samsung1');
  assert.equal(match.reason, 'phone_match');
});

test('matches Realme / Oppo / OnePlus ODialer AMR file', () => {
  const started = new Date(2026, 10, 25, 14, 10, 0);
  const ended = new Date(2026, 10, 25, 14, 12, 0);
  const call = {
    callId: 102,
    phone: '9421857115',
    leadName: 'Aarav Patel',
    startedAt: started.toISOString(),
    endedAt: ended.toISOString(),
    durationSeconds: 120,
  };
  const candidates = [
    {
      uri: 'content://tree/doc/oplus1',
      name: '+919421857115_20261125141005.amr',
      size: 192000,
      lastModified: ended.getTime() + 4000,
      mimeType: 'audio/amr',
      durationMs: 115000,
    },
  ];
  const match = matcher.findBestRecordingForCall(call, candidates, new Set());
  assert.ok(match);
  assert.equal(match.file.uri, 'content://tree/doc/oplus1');
  assert.equal(match.reason, 'phone_match');
});

test('matches Xiaomi / Redmi / Poco MIUI MP3 recording with country code in parentheses', () => {
  const started = new Date(2026, 10, 25, 15, 0, 0);
  const ended = new Date(2026, 10, 25, 15, 1, 0);
  const call = {
    callId: 103,
    phone: '9123456789',
    leadName: 'Rohan Kumar',
    startedAt: started.toISOString(),
    endedAt: ended.toISOString(),
    durationSeconds: 60,
  };
  const candidates = [
    {
      uri: 'content://tree/doc/miui1',
      name: 'Rohan(00919123456789)_20261125150003.mp3',
      size: 320000,
      lastModified: ended.getTime() + 3000,
      mimeType: 'audio/mpeg',
      durationMs: 57000,
    },
  ];
  const match = matcher.findBestRecordingForCall(call, candidates, new Set());
  assert.ok(match);
  assert.equal(match.file.uri, 'content://tree/doc/miui1');
  assert.equal(match.reason, 'phone_match');
});

test('matches Vivo / saved-contact recording by lead name + time window when phone digits absent', () => {
  const started = new Date(2026, 10, 25, 16, 30, 0);
  const ended = new Date(2026, 10, 25, 16, 31, 15);
  const call = {
    callId: 104,
    phone: '9988776655',
    leadName: 'Neha Verma',
    startedAt: started.toISOString(),
    endedAt: ended.toISOString(),
    durationSeconds: 75,
  };
  const candidates = [
    {
      uri: 'content://tree/doc/vivo1',
      name: 'Neha Verma 20261125_163004.m4a',
      size: 410000,
      lastModified: ended.getTime() + 2000,
      mimeType: 'audio/mp4',
      durationMs: 70000,
    },
  ];
  const match = matcher.findBestRecordingForCall(call, candidates, new Set());
  assert.ok(match);
  assert.equal(match.reason, 'name_and_time');
});

test('prevents duplicate fingerprint reuse across two calls and blocks anonymous match during overlapping sibling calls', () => {
  const started = new Date(2026, 10, 25, 17, 0, 0);
  const ended = new Date(2026, 10, 25, 17, 0, 40);
  const callA = {
    callId: 201,
    phone: '9000000001',
    leadName: 'Student One',
    startedAt: started.toISOString(),
    endedAt: ended.toISOString(),
    durationSeconds: 40,
  };
  const callB = {
    callId: 202,
    phone: '9000000002',
    leadName: 'Student Two',
    startedAt: new Date(ended.getTime() + 10000).toISOString(),
    endedAt: new Date(ended.getTime() + 50000).toISOString(),
    durationSeconds: 40,
  };
  const anonFile = {
    uri: 'content://tree/doc/anon1',
    name: '20261125_170002.m4a',
    size: 200000,
    lastModified: ended.getTime() + 2000,
    mimeType: 'audio/mp4',
    durationMs: 38000,
  };

  // Without sibling call -> anonymous timestamp+duration match succeeds
  const soloMatch = matcher.findBestRecordingForCall(callA, [anonFile], new Set(), [callA]);
  assert.ok(soloMatch);
  assert.equal(soloMatch.reason, 'time_and_duration');

  // Once claimed -> never matched again
  const claimed = new Set([soloMatch.fingerprint]);
  const reuse = matcher.findBestRecordingForCall(callA, [anonFile], claimed, [callA]);
  assert.equal(reuse, null);

  // With overlapping sibling call -> anonymous file is NOT guessed onto wrong call
  const ambiguous = matcher.findBestRecordingForCall(callA, [anonFile], new Set(), [callA, callB]);
  assert.equal(ambiguous, null);
});

test('brand setup guide covers Realme/Oppo/OnePlus, Samsung, Xiaomi/Poco, Vivo and generic Android', () => {
  const cfg = loadTs('src/services/recordingSyncConfig.ts', {
    '@react-native-async-storage/async-storage': { getItem: async () => null, setItem: async () => {} },
  });

  const oplus = cfg.buildBrandSetupGuide({
    manufacturer: 'realme',
    brand: 'realme',
    model: 'RMX3840',
    androidVersion: '16',
    sdkInt: 36,
    brandFamily: 'oplus',
    defaultDialerPackage: 'com.google.android.dialer',
    hasOplusRecorder: true,
    hasODialer: false,
    hasSamsungDialer: false,
    hasGoogleDialer: true,
    hasMiuiRecorder: false,
    hasVivoDialer: false,
    suggestedRelativePaths: ['Music/Recordings/Call Recordings'],
  });
  assert.equal(oplus.needsODialerInstall, true);
  assert.equal(oplus.recommendedPath, 'Music/Recordings/Call Recordings');

  const samsung = cfg.buildBrandSetupGuide({
    manufacturer: 'samsung',
    brand: 'samsung',
    model: 'SM-A556E',
    androidVersion: '15',
    sdkInt: 35,
    brandFamily: 'samsung',
    defaultDialerPackage: 'com.samsung.android.dialer',
    hasOplusRecorder: false,
    hasODialer: false,
    hasSamsungDialer: true,
    hasGoogleDialer: false,
    hasMiuiRecorder: false,
    hasVivoDialer: false,
    suggestedRelativePaths: ['Recordings/Call'],
  });
  assert.equal(samsung.recommendedPath, 'Recordings/Call');

  const xiaomi = cfg.buildBrandSetupGuide({
    manufacturer: 'Xiaomi',
    brand: 'POCO',
    model: 'M6 Pro',
    androidVersion: '14',
    sdkInt: 34,
    brandFamily: 'xiaomi',
    defaultDialerPackage: 'com.android.contacts',
    hasOplusRecorder: false,
    hasODialer: false,
    hasSamsungDialer: false,
    hasGoogleDialer: false,
    hasMiuiRecorder: true,
    hasVivoDialer: false,
    suggestedRelativePaths: ['MIUI/sound_recorder/call_rec'],
  });
  assert.equal(xiaomi.recommendedPath, 'MIUI/sound_recorder/call_rec');

  const vivo = cfg.buildBrandSetupGuide({
    manufacturer: 'vivo',
    brand: 'vivo',
    model: 'V30',
    androidVersion: '15',
    sdkInt: 35,
    brandFamily: 'vivo',
    defaultDialerPackage: 'com.vivo.dialer',
    hasOplusRecorder: false,
    hasODialer: false,
    hasSamsungDialer: false,
    hasGoogleDialer: false,
    hasMiuiRecorder: false,
    hasVivoDialer: true,
    suggestedRelativePaths: ['Record/Call'],
  });
  assert.equal(vivo.recommendedPath, 'Record/Call');
});

test('uploadStagedRecordingFile accepts AMR/MP3/M4A and confirms server-transcoded uploaded_file_size', async () => {
  const calls = [];
  const uploads = loadTs('src/services/recordingUploads.ts', {
    'expo-file-system': {
      File: class {
        constructor(uri) { this.uri = uri; }
        get exists() { return true; }
        get size() { return 24576; }
        delete() {}
      },
    },
    'expo/fetch': {
      fetch: async (url, options) => {
        calls.push({ url, options });
        return {
          ok: true,
          status: 201,
          json: async () => ({
            call_id: 555,
            file_size: 18400, // transcoded M4A size differs from uploaded AMR size
            uploaded_file_size: 24576,
            sha256: 'transcoded_sha',
            source_sha256: 'orig_amr_sha',
            duration_seconds: 62,
            transcoded: true,
          }),
        };
      },
    },
    './api': { API_BASE_URL: 'https://vaaniapp.co.in/api/v1' },
    './callDrafts': {
      readCallDraft: async () => null,
      patchCallDraft: async () => {},
      removeCallDraft: async () => {},
    },
  });

  // Override FormData inside test runtime
  globalThis.FormData = class {
    parts = [];
    append(k, v) { this.parts.push([k, v]); }
  };

  const res = await uploads.uploadStagedRecordingFile({
    callId: 555,
    localPath: '/data/user/0/com.vaani.caller/no_backup/call-recordings/call_555_test.amr',
    durationSeconds: 62,
    token: 'tok123',
    sourceType: 'OEM_AUTO_SYNC',
    originalFilename: '9876543210_20261125.amr',
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://vaaniapp.co.in/api/v1/calls/555/recording/');
  assert.equal(res.callId, 555);
  assert.equal(res.transcoded, true);
  assert.equal(res.uploadedFileSize, 24576);
});

test('matches real ODialer contact-name MP3 filename (Tuhina Di-2611251229.mp3) with zero phone digits', () => {
  const started = new Date(2026, 10, 25, 12, 29, 0);
  const ended = new Date(2026, 10, 25, 12, 29, 34);
  const call = {
    callId: 109,
    phone: '9876543210',
    leadName: 'Student',
    startedAt: started.toISOString(),
    endedAt: ended.toISOString(),
    durationSeconds: 34,
  };
  const candidates = [
    {
      uri: 'content://media/external/audio/media/1000097402',
      name: 'Tuhina Di-2611251229.mp3',
      size: 562320,
      lastModified: ended.getTime() + 3000,
      mimeType: 'audio/mpeg',
      folderName: 'Music/Recordings/Call Recordings',
      durationMs: 28116,
    },
  ];
  const match = matcher.findBestRecordingForCall(call, candidates, new Set(), [call]);
  assert.ok(match);
  assert.equal(match.file.uri, 'content://media/external/audio/media/1000097402');
});

test('legacy microphone call recorder stays disabled to guarantee zero calling lag', () => {
  const policy = loadTs('src/services/recordingPolicy.ts');
  assert.equal(policy.AUTO_CALL_RECORDING_ENABLED, false);
});

test('incomingCallSync builds CallLog candidates, skips missed calls, and deduplicates 30s buckets', () => {
  const incoming = loadTs('src/services/incomingCallSync.ts', {
    '@react-native-async-storage/async-storage': { getItem: async () => null, setItem: async () => {} },
    'react-native': { Platform: { OS: 'android' } },
    '../../modules/recording-sync/src': {
      hasCallLogPermission: () => true,
      scanRecentIncomingCalls: async () => [],
    },
    './api': { API_BASE_URL: 'https://vaaniapp.co.in/api/v1', apiRequest: async () => ({}) },
    './recordingMatcher': matcher,
  });

  const t0 = new Date(2026, 10, 25, 13, 0, 0).getTime();
  const res = incoming.buildCallLogIncomingCandidates([
    { callLogId: '1', phoneNumber: '+91 9876501234', startedAtMs: t0, endedAtMs: t0 + 95000, durationSeconds: 95 },
    { callLogId: '2', phoneNumber: '9876501234', startedAtMs: t0 + 5000, endedAtMs: t0 + 100000, durationSeconds: 95 },
    { callLogId: '3', phoneNumber: '9123456789', startedAtMs: t0 + 60000, endedAtMs: t0 + 60000, durationSeconds: 0 },
    { callLogId: '4', phoneNumber: '198', startedAtMs: t0 + 70000, endedAtMs: t0 + 80000, durationSeconds: 10 },
  ]);
  assert.equal(res.length, 1);
  assert.equal(res[0].phone_number, '+91 9876501234');
  assert.equal(res[0].duration_seconds, 95);
  assert.equal(res[0].source, 'CALL_LOG');
});

test('incomingCallSync MediaStore fallback catches unclaimed lead callback and ignores existing outbound calls', () => {
  const incoming = loadTs('src/services/incomingCallSync.ts', {
    '@react-native-async-storage/async-storage': { getItem: async () => null, setItem: async () => {} },
    'react-native': { Platform: { OS: 'android' } },
    '../../modules/recording-sync/src': {
      hasCallLogPermission: () => false,
      scanRecentIncomingCalls: async () => [],
    },
    './api': { API_BASE_URL: 'https://vaaniapp.co.in/api/v1', apiRequest: async () => ({}) },
    './recordingMatcher': matcher,
  });

  const outStart = new Date(2026, 10, 25, 11, 0, 0);
  const outEnd = new Date(2026, 10, 25, 11, 1, 0);
  const cbEnd = new Date(2026, 10, 25, 11, 35, 0);

  const knownCalls = [
    {
      callId: 501,
      phone: '9876543210',
      leadName: 'Priya Sharma',
      startedAt: outStart.toISOString(),
      endedAt: outEnd.toISOString(),
      durationSeconds: 60,
    },
  ];
  const files = [
    {
      // Overlaps existing outbound call -> MUST be skipped
      uri: 'content://media/audio/1',
      name: 'Call recording 9876543210_261125_110005.m4a',
      size: 250000,
      lastModified: outEnd.getTime() + 2000,
      mimeType: 'audio/mp4',
      durationMs: 58000,
    },
    {
      // Later incoming callback 35 mins later -> MUST be discovered!
      uri: 'content://media/audio/2',
      name: 'Call recording 9876543210_261125_113300.m4a',
      size: 480000,
      lastModified: cbEnd.getTime(),
      mimeType: 'audio/mp4',
      durationMs: 120000,
    },
  ];

  const candidates = incoming.buildMediaStoreIncomingCandidates(files, knownCalls, new Set());
  assert.equal(candidates.length, 1);
  assert.equal(candidates[0].phone_number, '9876543210');
  assert.equal(candidates[0].duration_seconds, 120);
  assert.equal(candidates[0].source, 'MEDIASTORE_RECORDING');
});

test('syncIncomingCallsWithServer caches ignored personal calls and returns matched inbound calls', async () => {
  const store = new Map();
  const requests = [];
  const t0 = Date.now() - 60_000;
  const incoming = loadTs('src/services/incomingCallSync.ts', {
    '@react-native-async-storage/async-storage': {
      getItem: async (k) => store.get(k) ?? null,
      setItem: async (k, v) => { store.set(k, v); },
    },
    'react-native': { Platform: { OS: 'android' } },
    '../../modules/recording-sync/src': {
      hasCallLogPermission: () => true,
      scanRecentIncomingCalls: async () => [
        { callLogId: '10', phoneNumber: '9876501234', startedAtMs: t0, endedAtMs: t0 + 90_000, durationSeconds: 90 },
        { callLogId: '11', phoneNumber: '9999900001', startedAtMs: t0 + 10_000, endedAtMs: t0 + 70_000, durationSeconds: 60 },
      ],
    },
    './api': {
      API_BASE_URL: 'https://vaaniapp.co.in/api/v1',
      apiRequest: async (url, opts) => {
        requests.push({ url, body: opts.body });
        return {
          synced: [
            {
              id: 888,
              lead: 42,
              lead_name: 'Aarav Patel',
              lead_phone: '9876501234',
              phone_number: '9876501234',
              direction: 'INBOUND',
              started_at: new Date(t0).toISOString(),
              ended_at: new Date(t0 + 90_000).toISOString(),
              duration_seconds: 90,
              has_recording: false,
              created: true,
            },
          ],
          created_count: 1,
          existing_count: 0,
          ignored_count: 1,
        };
      },
    },
    './recordingMatcher': matcher,
  });

  const first = await incoming.syncIncomingCallsWithServer({ userId: 7, token: 'tok' });
  assert.equal(first.usedCallLog, true);
  assert.equal(first.createdCount, 1);
  assert.equal(first.ignoredCount, 1);
  assert.equal(requests[0].body.calls.length, 2);

  // Second run without forceRescan skips the cached personal number 9999900001!
  const second = await incoming.syncIncomingCallsWithServer({ userId: 7, token: 'tok' });
  assert.equal(requests.length, 2);
  assert.equal(requests[1].body.calls.length, 1);
  assert.equal(requests[1].body.calls[0].phone_number, '9876501234');
});

test('OnePlus Android 15 avoids incompatible Play Store ODialer and offers working alternatives', () => {
  const cfg = loadTs('src/services/recordingSyncConfig.ts', {
    '@react-native-async-storage/async-storage': { getItem: async () => null, setItem: async () => {} },
  });
  const guide = cfg.buildBrandSetupGuide({
    manufacturer: 'OnePlus',
    brand: 'OnePlus',
    model: 'CPH2585',
    androidVersion: '15',
    sdkInt: 35,
    brandFamily: 'oplus',
    isOnePlus: true,
    oDialerLikelyIncompatible: true,
    defaultDialerPackage: 'com.google.android.dialer',
    hasOplusRecorder: false,
    hasODialer: false,
    hasSamsungDialer: false,
    hasGoogleDialer: true,
    hasMiuiRecorder: false,
    hasVivoDialer: false,
    hasAllFilesAccess: false,
    suggestedRelativePaths: ['Music/Recordings/Call Recordings'],
  });
  assert.equal(guide.oDialerIncompatible, true);
  assert.equal(guide.needsODialerInstall, false);
  assert.equal(guide.suggestThirdPartyRecorders, true);
  assert.equal(guide.suggestInAppFallback, true);
});

test('Poco MIUI/HyperOS guide prioritizes All Files Access + MIUI/sound_recorder/call_rec folder', () => {
  const cfg = loadTs('src/services/recordingSyncConfig.ts', {
    '@react-native-async-storage/async-storage': { getItem: async () => null, setItem: async () => {} },
  });
  const guide = cfg.buildBrandSetupGuide({
    manufacturer: 'Xiaomi',
    brand: 'POCO',
    model: 'X6 Pro',
    androidVersion: '15',
    sdkInt: 35,
    brandFamily: 'xiaomi',
    isPoco: true,
    defaultDialerPackage: 'com.android.contacts',
    hasOplusRecorder: false,
    hasODialer: false,
    hasSamsungDialer: false,
    hasGoogleDialer: false,
    hasMiuiRecorder: true,
    hasVivoDialer: false,
    hasAllFilesAccess: false,
    suggestedRelativePaths: ['MIUI/sound_recorder/call_rec'],
  });
  assert.equal(guide.needsAllFilesAccess, true);
  assert.equal(guide.recommendFolderPicker, true);
  assert.equal(guide.recommendedPath, 'MIUI/sound_recorder/call_rec');
  assert.equal(guide.zeroExtraApp, true);
});

test('Poco delayed flush (+6 min) matches by 10-digit phone and Share -> Vaani auto-matches best call', () => {
  const matcher = loadTs('src/services/recordingMatcher.ts');
  const start = new Date('2026-12-07T06:00:00.000Z');
  const end = new Date('2026-12-07T06:02:00.000Z');
  const call = {
    callId: 901,
    phone: '+91 98765 43210',
    leadName: 'Rohan Das',
    startedAt: start.toISOString(),
    endedAt: end.toISOString(),
    durationSeconds: 120,
  };
  const delayedFile = {
    uri: 'file:///storage/emulated/0/MIUI/sound_recorder/call_rec/Rohan(00919876543210)_20261207113000.mp3',
    name: 'Rohan(00919876543210)_20261207113000.mp3',
    size: 480000,
    lastModified: end.getTime() + 6 * 60_000, // 6 minutes late flush!
    mimeType: 'audio/mpeg',
    durationMs: 118000,
  };
  const res = matcher.findBestRecordingForCall(call, [delayedFile], new Set());
  assert.ok(res);
  assert.equal(res.reason, 'phone_match');

  const otherCall = {
    callId: 902,
    phone: '9111122222',
    leadName: 'Someone Else',
    startedAt: new Date(start.getTime() - 3600_000).toISOString(),
    endedAt: new Date(end.getTime() - 3600_000).toISOString(),
    durationSeconds: 30,
  };
  const sharedMatch = matcher.findBestCallForSharedAudio(
    { name: 'Call_recording_9876543210_20261207.m4a', lastModified: end.getTime() + 5000 },
    [otherCall, call]
  );
  assert.ok(sharedMatch);
  assert.equal(sharedMatch.call.callId, 901);
});

test('Native manifest & Kotlin module wire All Files Access, direct Poco/MIUI scanner, and diagnostics', () => {
  const projectRoot = path.resolve(__dirname, '..');
  const manifest = fs.readFileSync(
    path.join(projectRoot, 'modules/recording-sync/android/src/main/AndroidManifest.xml'),
    'utf8'
  );
  assert.ok(manifest.includes('android.permission.MANAGE_EXTERNAL_STORAGE'));
  assert.ok(manifest.includes('com.catalinagroup.callrecorder'));
  assert.ok(manifest.includes('com.nll.cb'));

  const kt = fs.readFileSync(
    path.join(projectRoot, 'modules/recording-sync/android/src/main/java/expo/modules/recordingsync/RecordingSyncModule.kt'),
    'utf8'
  );
  for (const sym of [
    'Function("hasAllFilesAccess")',
    'AsyncFunction("openAllFilesAccessSettings")',
    'AsyncFunction("diagnoseRecordingStorage")',
    'collectDirectStorageRecordings',
    'MediaStore.Files.getContentUri("external")',
    'MIUI/sound_recorder/call_rec',
    'oDialerLikelyIncompatible',
  ]) {
    assert.ok(kt.includes(sym), `Missing in RecordingSyncModule.kt: ${sym}`);
  }
});
