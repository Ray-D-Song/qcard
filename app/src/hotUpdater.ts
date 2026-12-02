import { HotUpdater, insights } from "@hot-updater/react-native";

export const hotUpdater = HotUpdater.init({
  baseURL: "https://qcard-hot-updater.songraysmail.workers.dev",
  requestHeaders: {
    "x-api-key": "RTs_2HtkgFV-Q8lCfLWS931QgkxmZxnShIm0gj2Lppw",
  },
  plugins: [insights()],
});
