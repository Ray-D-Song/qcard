import { HotUpdater, insights, useHotUpdaterStore } from "@hot-updater/react-native";

export type {
  HotUpdaterFallbackComponentProps,
  RunUpdateProcessResponse,
} from "@hot-updater/react-native";

export const hotUpdater = HotUpdater.init({
  baseURL: "https://qcard-hot-updater.songraysmail.workers.dev",
  requestHeaders: {
    "x-api-key": "RTs_2HtkgFV-Q8lCfLWS931QgkxmZxnShIm0gj2Lppw",
  },
  plugins: [insights()],
});

export function useHotUpdaterProgress(): {
  progress: number;
  isUpdateDownloaded: boolean;
} {
  const progress = useHotUpdaterStore((s) => s.progress);
  const isUpdateDownloaded = useHotUpdaterStore((s) => s.isUpdateDownloaded);
  return { progress, isUpdateDownloaded };
}
