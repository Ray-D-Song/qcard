import {
  HotUpdater,
  defineClientPlugin,
  insights,
  useHotUpdaterStore,
  type UpdateCheckResult,
} from "@hot-updater/react-native";

export type {
  HotUpdaterFallbackComponentProps,
  RunUpdateProcessResponse,
  UpdateCheckResult,
} from "@hot-updater/react-native";

type HotUpdaterErrorListener = (error: unknown) => void;
const errorListeners = new Set<HotUpdaterErrorListener>();

export function subscribeHotUpdaterError(listener: HotUpdaterErrorListener): () => void {
  errorListeners.add(listener);
  return () => {
    errorListeners.delete(listener);
  };
}

function notifyHotUpdaterError(error: unknown): void {
  console.warn('[HotUpdater] Error:', error);
  for (const listener of errorListeners) {
    listener(error);
  }
}

type HotUpdaterUpdateCheckListener = (result: UpdateCheckResult) => void;
const updateCheckListeners = new Set<HotUpdaterUpdateCheckListener>();

export function subscribeHotUpdaterUpdateCheck(
  listener: HotUpdaterUpdateCheckListener
): () => void {
  updateCheckListeners.add(listener);
  return () => {
    updateCheckListeners.delete(listener);
  };
}

const updateCheckObserverPlugin = defineClientPlugin({
  id: 'qcard-update-check-observer',
  setup: () => ({
    hooks: {
      onUpdateCheck(result) {
        for (const listener of updateCheckListeners) {
          listener(result);
        }
      },
    },
  }),
});

export const hotUpdater = HotUpdater.init({
  baseURL: "https://qcard-hot-updater.songraysmail.workers.dev",
  requestHeaders: {
    "x-api-key": "RTs_2HtkgFV-Q8lCfLWS931QgkxmZxnShIm0gj2Lppw",
  },
  plugins: [insights(), updateCheckObserverPlugin],
  onError: notifyHotUpdaterError,
});

export function useHotUpdaterProgress(): {
  progress: number;
  isUpdateDownloaded: boolean;
} {
  const progress = useHotUpdaterStore((s) => s.progress);
  const isUpdateDownloaded = useHotUpdaterStore((s) => s.isUpdateDownloaded);
  return { progress, isUpdateDownloaded };
}
