import type { ComponentType } from 'react';

/**
 * Web-safe no-op HotUpdater stub so Rsbuild / React Native Web bundles
 * do not import native TurboModules.
 */
export const hotUpdater = {
  wrap:
    (_options?: Record<string, unknown>) =>
    <P extends object>(Component: ComponentType<P>): ComponentType<P> =>
      Component,
};
