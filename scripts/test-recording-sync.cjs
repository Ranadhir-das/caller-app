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
