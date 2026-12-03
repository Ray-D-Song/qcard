import type { ComponentType } from 'react';

export interface HotUpdaterFallbackComponentProps {
  progress: number;
  status: 'CHECK_FOR_UPDATE' | 'UPDATING';
  message: string | null;
}

export interface RunUpdateProcessResponse {
  id: string;
  status: 'ROLLBACK' | 'UPDATE' | 'UP_TO_DATE';
  shouldForceUpdate: boolean;
  message: string | null;
}

export interface CheckForUpdateResult {
  id: string;
  message: string | null;
  shouldForceUpdate: boolean;
  status: 'ROLLBACK' | 'UPDATE';
  transitionKind?: 'INSTALL' | 'ADOPT_RELEASE' | 'USE_BUILTIN';
  updateBundle: () => Promise<boolean>;
}

export type UpdateCheckResult =
  | {
      status: 'UNCHANGED';
      channel: string;
      bundleId: string;
      releaseId: string | null;
      previousReleaseId: string | null;
    }
  | {
      status: 'UPDATE_AVAILABLE';
      channel: string;
      fromBundleId: string;
      fromReleaseId: string | null;
      toBundleId: string;
      toReleaseId: string | null;
      transitionKind: 'INSTALL' | 'ADOPT_RELEASE' | 'USE_BUILTIN';
      updateStatus: 'UPDATE' | 'ROLLBACK';
      shouldForceUpdate: boolean;
    };

/**
 * Web-safe no-op HotUpdater stub so Rsbuild / React Native Web bundles
 * do not import native TurboModules.
 */
export const hotUpdater = {
  wrap:
    (_options?: Record<string, unknown>) =>
    <P extends object>(Component: ComponentType<P>): ComponentType<P> =>
      Component,
  checkForUpdate: async (_options: { updateStrategy: 'appVersion' | 'fingerprint' }): Promise<CheckForUpdateResult | null> =>
    null,
  reload: async (): Promise<void> => {},
  getAppVersion: (): string | null => null,
  getChannel: (): string => 'web',
  getBundleId: (): string => '',
  getMinBundleId: (): string => '',
  isUpdateDownloaded: (): boolean => false,
};

export function subscribeHotUpdaterError(_listener: (error: unknown) => void): () => void {
  return () => {};
}

export function subscribeHotUpdaterUpdateCheck(
  _listener: (result: UpdateCheckResult) => void
): () => void {
  return () => {};
}

export function useHotUpdaterProgress(): {
  progress: number;
  isUpdateDownloaded: boolean;
} {
  return { progress: 0, isUpdateDownloaded: false };
}
