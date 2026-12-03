/* eslint-env jest */
import 'react-native-gesture-handler/jestSetup';

jest.mock('react-native-worklets', () =>
  require('react-native-worklets/lib/module/mock'),
);

jest.mock('react-native-reanimated/lib/module/css/native/proxy', () => ({
  setCSSEventHandler: jest.fn(),
}));

require('react-native-reanimated').setUpTests();

jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(() => Promise.resolve(null)),
  setItem: jest.fn(() => Promise.resolve()),
  removeItem: jest.fn(() => Promise.resolve()),
  clear: jest.fn(() => Promise.resolve()),
}));

jest.mock('react-native-enriched-markdown', () => ({
  EnrichedMarkdownText: () => null,
}));

jest.mock('react-native-webview', () => ({
  WebView: () => null,
}));

jest.mock('@react-native-documents/picker', () => ({
  pick: jest.fn(() => Promise.resolve([])),
  types: { allFiles: '*/*' },
  errorCodes: { OPERATION_CANCELED: 'OPERATION_CANCELED' },
  isErrorWithCode: () => false,
}));

jest.mock('react-native-image-picker', () => ({
  launchCamera: jest.fn(() => Promise.resolve({ didCancel: true })),
  launchImageLibrary: jest.fn(() => Promise.resolve({ didCancel: true })),
}));

jest.mock('react-native-blob-util', () => ({
  fs: {
    dirs: { CacheDir: '/tmp' },
    writeFile: jest.fn(() => Promise.resolve()),
  },
  config: jest.fn(() => ({
    fetch: jest.fn(() => Promise.resolve({ info: () => ({ status: 200 }) })),
  })),
}));

jest.mock('@hot-updater/react-native', () => ({
  defineClientPlugin: (plugin) => plugin,
  insights: () => ({ id: 'insights', name: 'insights' }),
  useHotUpdaterStore: (selector = (s) => s) =>
    selector({
      progress: 0,
      isUpdateDownloaded: false,
      artifactType: null,
      details: null,
    }),
  HotUpdater: {
    init: () => ({
      wrap: () => (Component) => Component,
      checkForUpdate: jest.fn(() => Promise.resolve(null)),
      reload: jest.fn(() => Promise.resolve()),
      getAppVersion: jest.fn(() => '1.0'),
      getBundleId: jest.fn(() => '00000000-0000-0000-0000-000000000000'),
      getMinBundleId: jest.fn(() => '00000000-0000-0000-0000-000000000000'),
      getChannel: jest.fn(() => 'production'),
      isUpdateDownloaded: jest.fn(() => false),
    }),
  },
}));

if (typeof global.fetch === 'undefined') {
  global.fetch = jest.fn(() =>
    Promise.resolve({
      ok: false,
      status: 401,
      json: async () => ({ error: 'Unauthorized' }),
    })
  );
}
