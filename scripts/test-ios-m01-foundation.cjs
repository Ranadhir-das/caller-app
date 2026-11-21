const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const root = path.join(__dirname, '..');

function transpile(relPath) {
  const source = fs.readFileSync(path.join(root, relPath), 'utf8');
  return ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
    },
  }).outputText;
}

// ============================================================================
// 1. CallstateModule.swift vs CallstateModule.ts Contract Verification
// ============================================================================

test('CallstateModule.ts remains unmodified and CallstateModule.swift implements all 9 methods + event', () => {
  const tsSource = fs.readFileSync(path.join(root, 'modules/callstate/src/CallstateModule.ts'), 'utf8');
  const swiftSource = fs.readFileSync(path.join(root, 'modules/callstate/ios/CallstateModule.swift'), 'utf8');

  // CallstateModule.ts must still require the native module directly without a silent JS fallback
  assert.match(tsSource, /export default requireNativeModule<CallstateModule>\('Callstate'\);/);

  // Swift module must register Name("Callstate") and Events("onCallStateChanged")
  assert.match(swiftSource, /Name\("Callstate"\)/);
  assert.match(swiftSource, /Events\("onCallStateChanged"\)/);

  // Explicit exception class for unsupported active iOS operations
  assert.match(swiftSource, /internal final class IosUnsupportedCallstateException:\s*Exception/);
  assert.match(swiftSource, /"ERR_IOS_UNSUPPORTED_CALLSTATE"/);

  // Passive functions return safe typed values
  assert.match(swiftSource, /Function\("startMonitoring"\)/);
  assert.match(swiftSource, /Function\("getCurrentState"\)\s*\{\s*\(\)\s*->\s*String\s+in[\s\S]*?return\s+"IDLE"/);
  assert.match(swiftSource, /Function\("isRecording"\)\s*\{\s*\(\)\s*->\s*Bool\s+in[\s\S]*?return\s+false/);
  assert.match(swiftSource, /Function\("getRecordingPath"\)\s*\{\s*\(\)\s*->\s*String\?\s+in[\s\S]*?return\s+nil/);
  assert.match(swiftSource, /Function\("getRecordingWarning"\)\s*\{\s*\(\)\s*->\s*String\?\s+in/);

  // Active Android calling/recording functions throw IosUnsupportedCallstateException (sync vs async preserved)
  assert.match(swiftSource, /Function\("startCall"\)\s*\{\s*\(_:\s*String\)\s+in[\s\S]*?throw\s+IosUnsupportedCallstateException\(\)/);
  assert.match(swiftSource, /AsyncFunction\("prepareRecording"\)\s*\{\s*\(\)\s*->\s*Bool\s+in[\s\S]*?throw\s+IosUnsupportedCallstateException\(\)/);
  assert.match(swiftSource, /AsyncFunction\("startRecording"\)\s*\{\s*\(\)\s*->\s*String\?\s+in[\s\S]*?throw\s+IosUnsupportedCallstateException\(\)/);
  assert.match(swiftSource, /AsyncFunction\("stopRecording"\)\s*\{\s*\(\)\s*->\s*String\?\s+in[\s\S]*?throw\s+IosUnsupportedCallstateException\(\)/);
});

// ============================================================================
// 2. IncomingCallBanner Platform Boundary & Rules of Hooks Verification
// ============================================================================

function createBannerHarness(platformOS) {
  let cursor = 0;
  const slots = [];
  const effects = [];
  let hookCalls = 0;
  let listenerCallback = null;
  let listenerRemoved = 0;
  const pushedRoutes = [];

  const reactMock = {
    useState(initial) {
      hookCalls++;
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [
        slots[i],
        (next) => {
          slots[i] = typeof next === 'function' ? next(slots[i]) : next;
        },
      ];
    },
    useRef(initial) {
      hookCalls++;
      const i = cursor++;
      if (!(i in slots)) slots[i] = { current: initial };
      return slots[i];
    },
    useEffect(fn, deps) {
      hookCalls++;
      const i = cursor++;
      const prev = slots[i];
      if (!prev || !deps || deps.some((d, idx) => d !== prev.deps[idx])) {
        effects.push(() => {
          prev?.cleanup?.();
          const cleanup = fn();
          slots[i] = { deps, cleanup };
        });
      }
    },
  };

  const jsxRuntime = {
    jsx: (type, props) => ({ type, props }),
    jsxs: (type, props) => ({ type, props }),
  };

  const mocks = {
    react: reactMock,
    'react/jsx-runtime': jsxRuntime,
    'react-native': {
      Modal: 'Modal',
      Platform: { OS: platformOS },
      Pressable: 'Pressable',
      StyleSheet: { create: (s) => s },
      Text: 'Text',
      View: 'View',
    },
    'expo-router': {
      router: {
        push: (route) => pushedRoutes.push(route),
      },
    },
    '../../modules/callstate/src/CallstateModule': {
      __esModule: true,
      default: {
        addListener: (eventName, cb) => {
          assert.equal(eventName, 'onCallStateChanged');
          listenerCallback = cb;
          return {
            remove() {
              listenerRemoved++;
            },
          };
        },
      },
    },
    '@/context/AppThemeContext': {
      useAppStyles: (fn) => {
        hookCalls++;
        return fn({
          surface: '#fff',
          accentSoft: '#eee',
          text: '#000',
          muted: '#666',
          primary: '#007aff',
          border: '#ccc',
        });
      },
      useAppTheme: () => {
        hookCalls++;
        return { colors: {} };
      },
    },
  };

  const exports = {};
  vm.runInNewContext(transpile('src/components/IncomingCallBanner.tsx'), {
    Object,
    Array,
    Error,
    Promise,
    exports,
    require: (name) => {
      assert.ok(name in mocks, `Unexpected require in IncomingCallBanner: ${name}`);
      return mocks[name];
    },
    console,
  });

  function renderTree() {
    cursor = 0;
    let tree = exports.IncomingCallBanner();
    while (tree && typeof tree.type === 'function') {
      tree = tree.type(tree.props || {});
    }
    const pending = effects.splice(0);
    pending.forEach((fn) => fn());
    return tree;
  }

  function unmount() {
    slots.forEach((slot) => {
      if (slot && typeof slot.cleanup === 'function') {
        slot.cleanup();
      }
    });
  }

  return {
    renderTree,
    unmount,
    getHookCalls: () => hookCalls,
    getListener: () => listenerCallback,
    getListenerRemoved: () => listenerRemoved,
    pushedRoutes,
  };
}

function collectNodes(tree) {
  if (!tree || typeof tree !== 'object') return [];
  if (Array.isArray(tree)) return tree.flatMap(collectNodes);
  const children = tree.props?.children;
  return [tree, ...collectNodes(children)];
}

function nodeText(tree) {
  if (tree == null || typeof tree === 'boolean') return '';
  if (Array.isArray(tree)) return tree.map(nodeText).join('');
  if (typeof tree === 'object') return nodeText(tree.props?.children);
  return String(tree);
}

test('IncomingCallBanner on iOS returns null at outer boundary with zero hooks and zero native listeners', () => {
  const h = createBannerHarness('ios');
  const tree = h.renderTree();
  assert.equal(tree, null);
  assert.equal(h.getHookCalls(), 0);
  assert.equal(h.getListener(), null);
});

test('IncomingCallBanner on Android mounts inner component, detects RINGING -> IDLE, navigates to enquiry, and cleans up', () => {
  const h = createBannerHarness('android');
  const initialTree = h.renderTree();
  assert.equal(initialTree, null);
  assert.ok(h.getHookCalls() > 0);
  assert.equal(typeof h.getListener(), 'function');

  // Simulate incoming ringing call followed by disconnect (IDLE)
  h.getListener()({ state: 'RINGING', phoneNumber: ' +919876543210 ' });
  assert.equal(h.renderTree(), null);

  h.getListener()({ state: 'IDLE' });
  const modalTree = h.renderTree();
  assert.ok(modalTree);
  assert.equal(modalTree.type, 'Modal');
  assert.equal(modalTree.props.visible, true);
  assert.match(nodeText(modalTree), /\+919876543210/);

  const registerBtn = collectNodes(modalTree).find(
    (n) => n.type === 'Pressable' && nodeText(n) === 'Register Enquiry'
  );
  assert.ok(registerBtn);
  registerBtn.props.onPress();

  assert.equal(h.pushedRoutes.length, 1);
  assert.equal(h.pushedRoutes[0].pathname, '/incoming-enquiry');
  assert.equal(h.pushedRoutes[0].params.phone_number, '+919876543210');
  assert.equal(h.renderTree(), null);

  h.unmount();
  assert.equal(h.getListenerRemoved(), 1);
});

// ============================================================================
// 3. Secure iOS Authentication Bootstrap & Keychain Hygiene Tests
// ============================================================================

function createAuthHarness({
  platformOS = 'ios',
  initialMarker = null,
  initialToken = null,
  initialSession = null,
  failDeleteToken = false,
  throwOnDelete = false,
  throwOnStorageRead = false,
} = {}) {
  const asyncStore = new Map();
  if (initialMarker !== null) {
    asyncStore.set('vaani.ios.install_marker.v1', initialMarker);
  }
  const secureStore = new Map();
  if (initialToken !== null) {
    secureStore.set('caller_auth_token', initialToken);
  }
  if (initialSession !== null) {
    secureStore.set('caller_session_id', initialSession);
  }

  const secureWriteOptions = [];
  const apiCalls = [];

  const mocks = {
    '@react-native-async-storage/async-storage': {
      __esModule: true,
      default: {
        getItem: async (key) => {
          if (throwOnStorageRead) throw new Error('AsyncStorage read failure');
          return asyncStore.has(key) ? asyncStore.get(key) : null;
        },
        setItem: async (key, val) => {
          asyncStore.set(key, val);
        },
        removeItem: async (key) => {
          asyncStore.delete(key);
        },
      },
    },
    'expo-secure-store': {
      WHEN_UNLOCKED_THIS_DEVICE_ONLY: 6,
      getItemAsync: async (key) => (secureStore.has(key) ? secureStore.get(key) : null),
      setItemAsync: async (key, val, options) => {
        secureStore.set(key, val);
        secureWriteOptions.push({ key, options });
      },
      deleteItemAsync: async (key) => {
        if (throwOnDelete) throw new Error('Keychain locked');
        if (failDeleteToken && key === 'caller_auth_token') {
          // Simulate silent SecItemDelete failure while Keychain is locked
          return;
        }
        secureStore.delete(key);
      },
    },
    'react-native': {
      Platform: { OS: platformOS },
      AppState: {
        currentState: 'active',
        addEventListener: () => ({ remove() {} }),
      },
    },
    './api': {
      apiRequest: async (url, opts) => {
        apiCalls.push({ url, opts });
        if (url === '/mobile/me/') {
          return { id: 7, username: 'caller1', email: 'c@vaani.in', name: 'Caller', role: 'CALLER' };
        }
        if (url === '/mobile/login/verify/') {
          return {
            token: 'new-jwt-token',
            session_id: 'new-session-id',
            user: { id: 7, username: 'caller1', email: 'c@vaani.in', name: 'Caller', role: 'CALLER' },
          };
        }
        return {};
      },
    },
    './capabilities': {
      isCallerCapable: () => true,
      isCounselorCapable: () => false,
      isDualRole: () => false,
      isFaceVerificationExempt: () => false,
    },
    './employeeLocation': {
      stopEmployeeLocation: async () => {},
    },
  };

  const authExports = {};
  vm.runInNewContext(transpile('src/services/auth.ts'), {
    Object,
    Array,
    Error,
    Promise,
    exports: authExports,
    require: (name) => {
      if (name in mocks) return mocks[name];
      throw new Error(`Unexpected require in auth.ts: ${name}`);
    },
    AbortController,
    setTimeout,
    clearTimeout,
  });

  // Also load AuthContext.tsx against authExports to test restoreSession end-to-end
  let latestContextValue = null;
  const effects = [];
  const slots = [];
  let cursor = 0;

  const reactMock = {
    createContext: () => ({ Provider: 'AuthContextProvider' }),
    useContext: () => latestContextValue,
    useState(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial;
      return [
        slots[i],
        (next) => {
          slots[i] = typeof next === 'function' ? next(slots[i]) : next;
        },
      ];
    },
    useRef(initial) {
      const i = cursor++;
      if (!(i in slots)) slots[i] = { current: initial };
      return slots[i];
    },
    useEffect(fn, deps) {
      const i = cursor++;
      const prev = slots[i];
      if (!prev || !deps || deps.some((d, idx) => d !== prev.deps[idx])) {
        slots[i] = { deps };
        effects.push(fn);
      }
    },
  };

  const contextExports = {};
  vm.runInNewContext(transpile('src/context/AuthContext.tsx'), {
    Object,
    Array,
    Error,
    Promise,
    exports: contextExports,
    require: (name) => {
      if (name === 'react') return reactMock;
      if (name === 'react/jsx-runtime') {
        return {
          jsx: (type, props) => {
            if (type === 'AuthContextProvider') latestContextValue = props.value;
            return { type, props };
          },
          jsxs: (type, props) => ({ type, props }),
        };
      }
      if (name === '@/services/auth') return authExports;
      if (name in mocks) return mocks[name];
      throw new Error(`Unexpected require in AuthContext.tsx: ${name}`);
    },
    console: { log() {}, warn() {}, error() {} },
    setInterval: () => 1,
    clearInterval() {},
  });

  async function mountAuthProvider() {
    cursor = 0;
    contextExports.AuthProvider({ children: null });
    const pending = effects.splice(0);
    pending.forEach((fn) => fn());
    await new Promise((r) => setImmediate(r));
    await new Promise((r) => setImmediate(r));
    cursor = 0;
    contextExports.AuthProvider({ children: null });
    return latestContextValue;
  }

  return {
    authExports,
    asyncStore,
    secureStore,
    secureWriteOptions,
    apiCalls,
    mountAuthProvider,
  };
}

test('iOS first installation scrubs residual Keychain credentials, verifies deletion, writes marker, and starts unauthenticated', async () => {
  const h = createAuthHarness({
    platformOS: 'ios',
    initialMarker: null,
    initialToken: 'stale-keychain-token',
    initialSession: 'stale-keychain-session',
  });

  const ctx = await h.mountAuthProvider();
  assert.equal(h.secureStore.get('caller_auth_token'), undefined);
  assert.equal(h.secureStore.get('caller_session_id'), undefined);
  assert.equal(h.asyncStore.get('vaani.ios.install_marker.v1'), '1');
  assert.equal(ctx.token, null);
  assert.equal(ctx.user, null);
  assert.equal(ctx.loading, false);
  assert.equal(h.apiCalls.length, 0);
});

test('iOS normal relaunch with existing marker preserves Keychain credentials and restores authenticated session', async () => {
  const h = createAuthHarness({
    platformOS: 'ios',
    initialMarker: '1',
    initialToken: 'valid-ios-token',
    initialSession: 'valid-ios-session',
  });

  const ctx = await h.mountAuthProvider();
  assert.equal(h.secureStore.get('caller_auth_token'), 'valid-ios-token');
  assert.equal(h.secureStore.get('caller_session_id'), 'valid-ios-session');
  assert.equal(ctx.token, 'valid-ios-token');
  assert.equal(ctx.user?.username, 'caller1');
  assert.equal(ctx.loading, false);
  assert.equal(h.apiCalls.length, 1);
  assert.equal(h.apiCalls[0].url, '/mobile/me/');
});

test('iOS reinstall (AsyncStorage wiped on uninstall while Keychain persists) scrubs stale Keychain tokens before login', async () => {
  const h = createAuthHarness({
    platformOS: 'ios',
    initialMarker: '1',
    initialToken: 'old-install-token',
    initialSession: 'old-install-session',
  });

  // Simulate app uninstall + reinstall: AsyncStorage is cleared by iOS, Keychain remains
  h.asyncStore.clear();

  const hygiene = await h.authExports.ensureIosFreshInstallKeychainHygiene();
  assert.equal(hygiene.clean, true);
  assert.equal(hygiene.scrubbed, true);
  assert.equal(h.secureStore.has('caller_auth_token'), false);
  assert.equal(h.secureStore.has('caller_session_id'), false);
  assert.equal(h.asyncStore.get('vaani.ios.install_marker.v1'), '1');
});

test('iOS partial deletion failure fails closed without trusting marker or calling /mobile/me/', async () => {
  const h = createAuthHarness({
    platformOS: 'ios',
    initialMarker: null,
    initialToken: 'undeletable-token',
    initialSession: 'stale-session',
    failDeleteToken: true,
  });

  const ctx = await h.mountAuthProvider();
  // Marker MUST NOT be written when a residual credential survives deletion
  assert.equal(h.asyncStore.has('vaani.ios.install_marker.v1'), false);
  // Session MUST fail closed to unauthenticated without calling /mobile/me/
  assert.equal(ctx.token, null);
  assert.equal(ctx.user, null);
  assert.equal(ctx.loading, false);
  assert.equal(h.apiCalls.length, 0);
});

test('iOS verifyLogin writes Keychain items with WHEN_UNLOCKED_THIS_DEVICE_ONLY while Android preserves default write semantics', async () => {
  const iosHarness = createAuthHarness({ platformOS: 'ios', initialMarker: '1' });
  await iosHarness.authExports.verifyLogin('challenge-1', 'base64-photo', true, null);
  assert.equal(iosHarness.secureWriteOptions.length, 2);
  assert.equal(iosHarness.secureWriteOptions[0].key, 'caller_auth_token');
  assert.equal(iosHarness.secureWriteOptions[0].options?.keychainAccessible, 6);
  assert.equal(iosHarness.secureWriteOptions[1].key, 'caller_session_id');
  assert.equal(iosHarness.secureWriteOptions[1].options?.keychainAccessible, 6);

  const androidHarness = createAuthHarness({
    platformOS: 'android',
    initialMarker: null,
    initialToken: 'android-existing-token',
    initialSession: 'android-existing-session',
  });
  const ctx = await androidHarness.mountAuthProvider();
  // Android never deletes token even when iOS marker is absent
  assert.equal(ctx.token, 'android-existing-token');
  assert.equal(ctx.user?.username, 'caller1');
  assert.equal(androidHarness.asyncStore.has('vaani.ios.install_marker.v1'), false);

  await androidHarness.authExports.verifyLogin('challenge-2', 'base64-photo', true, null);
  assert.equal(androidHarness.secureWriteOptions[0].key, 'caller_auth_token');
  assert.equal(androidHarness.secureWriteOptions[0].options, undefined);
});

// ============================================================================
// 4. app.json & package.json iOS Configuration Validation
// ============================================================================

test('app.json and package.json contain hardened iOS configuration and preserve Android configuration', () => {
  const appJson = JSON.parse(fs.readFileSync(path.join(root, 'app.json'), 'utf8'));
  const pkgJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  const expo = appJson.expo;

  assert.equal(expo.name, 'Vaani');
  assert.equal(expo.scheme, 'vaani');
  assert.equal(expo.ios.bundleIdentifier, 'com.vaani.caller');
  assert.equal(expo.ios.supportsTablet, false);
  assert.equal(expo.ios.buildNumber, '1');

  // Info.plist keys
  const plist = expo.ios.infoPlist;
  assert.ok(plist.NSCameraUsageDescription && plist.NSCameraUsageDescription.length > 10);
  assert.ok(plist.NSPhotoLibraryUsageDescription && plist.NSPhotoLibraryUsageDescription.length > 10);
  assert.ok(plist.NSLocationWhenInUseUsageDescription && plist.NSLocationWhenInUseUsageDescription.length > 10);
  assert.deepEqual(plist.LSApplicationQueriesSchemes, ['whatsapp', 'tel']);
  assert.equal(plist.ITSAppUsesNonExemptEncryption, false);

  // Apple privacy manifest required-reason API declarations
  const privacy = expo.ios.privacyManifests;
  assert.equal(privacy.NSPrivacyTracking, false);
  const apiTypes = new Map(
    privacy.NSPrivacyAccessedAPITypes.map((item) => [
      item.NSPrivacyAccessedAPIType,
      item.NSPrivacyAccessedAPITypeReasons,
    ])
  );
  assert.deepEqual(apiTypes.get('NSPrivacyAccessedAPICategoryUserDefaults'), ['CA92.1']);
  assert.deepEqual(apiTypes.get('NSPrivacyAccessedAPICategoryFileTimestamp'), ['C617.1']);
  assert.deepEqual(apiTypes.get('NSPrivacyAccessedAPICategorySystemBootTime'), ['35F9.1']);
  assert.deepEqual(apiTypes.get('NSPrivacyAccessedAPICategoryDiskSpace'), ['E174.1']);

  // Location plugin: foreground-only on iOS, background preserved on Android
  const locationPlugin = expo.plugins.find((p) => Array.isArray(p) && p[0] === 'expo-location')[1];
  assert.equal(locationPlugin.isIosBackgroundLocationEnabled, false);
  assert.equal(locationPlugin.isAndroidBackgroundLocationEnabled, true);
  assert.equal(locationPlugin.isAndroidForegroundServiceEnabled, true);

  // Android config preserved
  assert.equal(expo.android.package, 'com.vaani.caller');
  assert.equal(expo.android.versionCode, 30);

  // package.json prebuild:ios script
  assert.equal(pkgJson.scripts['prebuild:ios'], 'expo prebuild --platform ios --no-install');
});
