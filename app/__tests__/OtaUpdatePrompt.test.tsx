import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

jest.mock('@hot-updater/react-native', () => {
  const mockState: Record<string, unknown> = {
    onError: undefined,
    onUpdateCheck: undefined,
    isDownloaded: false,
  };
  return {
    __testState: mockState,
    defineClientPlugin: (plugin: {
      setup?: (ctx: unknown) => { hooks?: { onUpdateCheck?: (result: unknown) => void } };
    }) => {
      const configured = plugin.setup?.({});
      if (configured?.hooks?.onUpdateCheck) {
        mockState.onUpdateCheck = configured.hooks.onUpdateCheck;
      }
      return plugin;
    },
    insights: () => ({ id: 'insights', name: 'insights' }),
    useHotUpdaterStore: (selector?: (s: { progress: number; isUpdateDownloaded: boolean }) => unknown) => {
      const snap = {
        progress: 0.25,
        isUpdateDownloaded: Boolean(mockState.isDownloaded),
      };
      return selector ? selector(snap) : snap;
    },
    HotUpdater: {
      init: (options: Record<string, unknown>) => {
        mockState.onError = options.onError;
        return {
          wrap: () => (Component: React.ComponentType) => Component,
          checkForUpdate: jest.fn(),
          reload: jest.fn(() => Promise.resolve()),
          getAppVersion: jest.fn(() => '1.0'),
          getBundleId: jest.fn(() => '00000000-0000-0000-0000-000000000000'),
          getMinBundleId: jest.fn(() => '00000000-0000-0000-0000-000000000000'),
          getChannel: jest.fn(() => 'production'),
          isUpdateDownloaded: jest.fn(() => Boolean(mockState.isDownloaded)),
        };
      },
    },
  };
});

import * as HotUpdaterNativePkg from '@hot-updater/react-native';
import { hotUpdater } from '../src/hotUpdater';
import {
  clearPendingOtaUpdate,
  notifyStartupOtaResult,
  OtaUpdatePromptModal,
  OtaUpdateSettingsCard,
} from '../src/components/OtaUpdatePrompt';

const testState = (
  HotUpdaterNativePkg as unknown as {
    __testState: {
      onError: ((error: unknown) => void) | undefined;
      onUpdateCheck: ((result: unknown) => void) | undefined;
      isDownloaded: boolean;
    };
  }
).__testState;

function collectText(
  node:
    | ReactTestRenderer.ReactTestRendererJSON
    | ReactTestRenderer.ReactTestRendererJSON[]
    | null
): string {
  if (!node) return '';
  if (Array.isArray(node)) return node.map(collectText).join(' ');
  return (node.children ?? [])
    .map((child) => (typeof child === 'string' ? child : collectText(child)))
    .join(' ');
}

describe('OtaUpdatePrompt', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    testState.isDownloaded = false;
    clearPendingOtaUpdate();
  });

  test('closes stuck bottom download bar when HotUpdater.init onError fires', async () => {
    let tree: ReactTestRenderer.ReactTestRenderer | undefined;
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(<OtaUpdatePromptModal />);
      notifyStartupOtaResult({
        id: 'rel-1',
        status: 'UPDATE',
        shouldForceUpdate: false,
        message: 'OTA test',
      });
    });

    expect(collectText(tree!.toJSON())).toContain('正在后台下载新版本');

    await ReactTestRenderer.act(async () => {
      testState.onError?.(new Error('network timeout'));
    });

    expect(tree!.toJSON()).toBeNull();

    await ReactTestRenderer.act(async () => {
      tree?.unmount();
    });
  });

  test('hides duplicate floating toast during manual check and shows error if check fails', async () => {
    let resolveCheck: ((value: unknown) => void) | undefined;
    (hotUpdater.checkForUpdate as jest.Mock).mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveCheck = resolve;
        })
    );

    let tree: ReactTestRenderer.ReactTestRenderer | undefined;
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(
        <>
          <OtaUpdateSettingsCard />
          <OtaUpdatePromptModal />
        </>
      );
      notifyStartupOtaResult({
        id: 'rel-2',
        status: 'UPDATE',
        shouldForceUpdate: false,
        message: 'Startup pending',
      });
    });

    expect(collectText(tree!.toJSON())).toContain('正在后台下载新版本');

    const buttons = tree!.root.findAll(
      (node) =>
        typeof node.props?.onPress === 'function' && collectText(node as never).includes('检查更新')
    );
    const checkBtn = buttons[buttons.length - 1]!;

    await ReactTestRenderer.act(async () => {
      checkBtn.props.onPress();
    });

    expect(collectText(tree!.toJSON())).not.toContain('正在后台下载新版本');
    expect(collectText(tree!.toJSON())).toContain('正在检查...');

    await ReactTestRenderer.act(async () => {
      testState.onError?.(new Error('请求超时'));
      resolveCheck?.(null);
    });

    expect(collectText(tree!.toJSON())).toContain('请求超时');
    expect(collectText(tree!.toJSON())).not.toContain('当前已是最新版本');

    await ReactTestRenderer.act(async () => {
      tree?.unmount();
    });
  });

  test('suppresses startup bottom bar when post-reload check reports ADOPT_RELEASE', async () => {
    let tree: ReactTestRenderer.ReactTestRenderer | undefined;
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(<OtaUpdatePromptModal />);
      testState.onUpdateCheck?.({
        status: 'UPDATE_AVAILABLE',
        channel: 'production',
        fromBundleId: 'bundle-new',
        fromReleaseId: 'rel-new',
        toBundleId: 'bundle-new',
        toReleaseId: 'rel-new',
        transitionKind: 'ADOPT_RELEASE',
        updateStatus: 'UPDATE',
        shouldForceUpdate: false,
        updateStrategy: 'appVersion',
      });
      notifyStartupOtaResult({
        id: 'rel-new',
        status: 'UPDATE',
        shouldForceUpdate: false,
        message: 'Adopted release',
      });
    });

    expect(tree!.toJSON()).toBeNull();

    // Also clears if notifyStartupOtaResult arrives before onUpdateCheck
    await ReactTestRenderer.act(async () => {
      notifyStartupOtaResult({
        id: 'rel-late',
        status: 'UPDATE',
        shouldForceUpdate: false,
        message: 'Late check',
      });
    });
    expect(collectText(tree!.toJSON())).toContain('正在后台下载新版本');

    await ReactTestRenderer.act(async () => {
      testState.onUpdateCheck?.({
        status: 'UPDATE_AVAILABLE',
        channel: 'production',
        fromBundleId: 'bundle-late',
        fromReleaseId: 'rel-late',
        toBundleId: 'bundle-late',
        toReleaseId: 'rel-late',
        transitionKind: 'ADOPT_RELEASE',
        updateStatus: 'UPDATE',
        shouldForceUpdate: false,
        updateStrategy: 'appVersion',
      });
    });
    expect(tree!.toJSON()).toBeNull();

    await ReactTestRenderer.act(async () => {
      tree?.unmount();
    });
  });

  test('manual check handles ADOPT_RELEASE without claiming a download is ready', async () => {
    const updateBundle = jest.fn(() => Promise.resolve(true));
    (hotUpdater.checkForUpdate as jest.Mock).mockResolvedValue({
      id: 'rel-adopted',
      status: 'UPDATE',
      shouldForceUpdate: false,
      message: 'Adopted release',
      transitionKind: 'ADOPT_RELEASE',
      rolloutCohortCount: 1000,
      targetCohorts: [],
      updateBundle,
    });

    let tree: ReactTestRenderer.ReactTestRenderer | undefined;
    await ReactTestRenderer.act(async () => {
      tree = ReactTestRenderer.create(<OtaUpdateSettingsCard />);
    });

    const buttons = tree!.root.findAll(
      (node) =>
        typeof node.props?.onPress === 'function' && collectText(node as never).includes('检查更新')
    );
    const checkBtn = buttons[buttons.length - 1]!;

    await ReactTestRenderer.act(async () => {
      await checkBtn.props.onPress();
    });

    expect(updateBundle).toHaveBeenCalledTimes(1);
    expect(collectText(tree!.toJSON())).toContain('当前已是最新版本');
    expect(collectText(tree!.toJSON())).not.toContain('重启应用即可生效');

    await ReactTestRenderer.act(async () => {
      tree?.unmount();
    });
  });
});
