import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Modal, Platform, View } from 'react-native';
import { CheckCircle2, RefreshCw, Sparkles } from 'lucide-react-native';
import { BrandLogoMark } from '~/components/BrandLogo';
import { Badge } from '~/components/ui/badge';
import { Button } from '~/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '~/components/ui/card';
import { Progress } from '~/components/ui/progress';
import { Text } from '~/components/ui/text';
import {
  hotUpdater,
  subscribeHotUpdaterError,
  subscribeHotUpdaterUpdateCheck,
  useHotUpdaterProgress,
  type HotUpdaterFallbackComponentProps,
  type RunUpdateProcessResponse,
} from '~/hotUpdater';

interface PendingOtaUpdate {
  id: string;
  status: 'UPDATE' | 'ROLLBACK';
  message: string | null;
}

let pendingOtaUpdate: PendingOtaUpdate | null = null;
const otaListeners = new Set<(next: PendingOtaUpdate | null) => void>();
let manualCheckActive = false;
const manualCheckListeners = new Set<(active: boolean) => void>();
const suppressedStartupUpdateIds = new Set<string>();

function setPendingOtaUpdate(next: PendingOtaUpdate | null): void {
  pendingOtaUpdate = next;
  for (const listener of otaListeners) {
    listener(pendingOtaUpdate);
  }
}

export function clearPendingOtaUpdate(): void {
  if (pendingOtaUpdate === null) return;
  setPendingOtaUpdate(null);
}

function setManualCheckActive(active: boolean): void {
  if (manualCheckActive === active) return;
  manualCheckActive = active;
  for (const listener of manualCheckListeners) {
    listener(manualCheckActive);
  }
}

subscribeHotUpdaterError(() => {
  if (pendingOtaUpdate !== null && !hotUpdater.isUpdateDownloaded()) {
    clearPendingOtaUpdate();
  }
});

subscribeHotUpdaterUpdateCheck((result) => {
  if (result.status === 'UPDATE_AVAILABLE') {
    const updateId = result.toReleaseId ?? result.toBundleId;
    const isNoopAdoption =
      result.toBundleId === result.fromBundleId ||
      (result.transitionKind !== 'INSTALL' && !hotUpdater.isUpdateDownloaded());

    if (isNoopAdoption) {
      suppressedStartupUpdateIds.add(updateId);
      if (pendingOtaUpdate?.id === updateId && !hotUpdater.isUpdateDownloaded()) {
        clearPendingOtaUpdate();
      }
    } else {
      suppressedStartupUpdateIds.delete(updateId);
    }
    return;
  }

  if (pendingOtaUpdate !== null && !hotUpdater.isUpdateDownloaded()) {
    const currentUpdateId = result.releaseId ?? result.bundleId;
    if (
      pendingOtaUpdate.id === currentUpdateId ||
      pendingOtaUpdate.id === result.previousReleaseId
    ) {
      clearPendingOtaUpdate();
    }
  }
});

export function notifyStartupOtaResult(response: RunUpdateProcessResponse): void {
  if (suppressedStartupUpdateIds.delete(response.id)) {
    return;
  }
  if (response.status === 'UP_TO_DATE' || response.shouldForceUpdate) {
    return;
  }
  setPendingOtaUpdate({
    id: response.id,
    status: response.status,
    message: response.message,
  });
}

export function OtaFallbackScreen({
  progress,
  status,
  message,
}: Pick<HotUpdaterFallbackComponentProps, 'progress' | 'status' | 'message'>) {
  const pct = Math.max(0, Math.min(100, Math.round(progress * 100)));
  const isUpdating = status === 'UPDATING';

  return (
    <View className="flex-1 items-center justify-center bg-background px-8 gap-5">
      <BrandLogoMark size="lg" />
      <View className="items-center gap-1.5">
        <Text className="text-lg font-bold text-foreground">
          {isUpdating ? '正在更新 QCard...' : '正在检查应用更新...'}
        </Text>
        {Boolean(message) && (
          <Text className="text-xs text-muted-foreground text-center max-w-xs">
            {message}
          </Text>
        )}
      </View>

      {isUpdating ? (
        <View className="w-full max-w-xs gap-2">
          <Progress value={pct} />
          <Text className="text-xs text-muted-foreground text-center">
            {`已下载 ${pct}%，完成后将自动重启`}
          </Text>
        </View>
      ) : (
        <ActivityIndicator size="small" color="#0284c7" />
      )}
    </View>
  );
}

export function OtaUpdatePromptModal() {
  const [update, setUpdate] = useState<PendingOtaUpdate | null>(() => pendingOtaUpdate);
  const [hiddenForManualCheck, setHiddenForManualCheck] = useState(() => manualCheckActive);
  const [dismissedId, setDismissedId] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  const { progress, isUpdateDownloaded } = useHotUpdaterProgress();

  useEffect(() => {
    const listener = (next: PendingOtaUpdate | null) => setUpdate(next);
    otaListeners.add(listener);
    return () => {
      otaListeners.delete(listener);
    };
  }, []);

  useEffect(() => {
    const listener = (active: boolean) => setHiddenForManualCheck(active);
    manualCheckListeners.add(listener);
    return () => {
      manualCheckListeners.delete(listener);
    };
  }, []);

  if (Platform.OS === 'web' || hiddenForManualCheck || !update || dismissedId === update.id) {
    return null;
  }

  const pct = Math.max(0, Math.min(100, Math.round(progress * 100)));

  if (!isUpdateDownloaded) {
    return (
      <View
        pointerEvents="none"
        className="absolute left-4 right-4 bottom-24 z-50 rounded-xl border border-border bg-card/95 px-3.5 py-2.5 shadow-lg gap-1.5"
      >
        <View className="flex-row items-center justify-between gap-2">
          <View className="flex-row items-center gap-1.5">
            <Sparkles size={14} color="#0284c7" />
            <Text className="text-xs font-medium text-foreground">正在后台下载新版本</Text>
          </View>
          <Text className="text-xs font-semibold text-primary">{pct}%</Text>
        </View>
        <Progress value={pct} />
      </View>
    );
  }

  const handleRestart = async () => {
    if (reloading) return;
    setReloading(true);
    try {
      await hotUpdater.reload();
    } catch {
      setReloading(false);
    }
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => setDismissedId(update.id)}>
      <View className="flex-1 items-center justify-center bg-black/50 px-6">
        <View className="w-full max-w-sm rounded-2xl border border-border bg-card p-5 gap-4 shadow-xl">
          <View className="flex-row items-center gap-2.5">
            <View className="h-9 w-9 rounded-xl bg-primary/15 items-center justify-center">
              <Sparkles size={18} color="#0284c7" />
            </View>
            <View className="flex-1 min-w-0">
              <Text className="text-base font-bold text-foreground">
                {update.status === 'ROLLBACK' ? '版本回退已就绪' : '发现新版本并已下载'}
              </Text>
              <Text className="text-xs text-muted-foreground">
                重启应用即可立即生效
              </Text>
            </View>
          </View>

          {Boolean(update.message) && (
            <View className="rounded-xl border border-border bg-secondary/40 px-3.5 py-2.5">
              <Text className="text-xs text-foreground leading-relaxed">
                {update.message}
              </Text>
            </View>
          )}

          <View className="flex-row items-center gap-2.5">
            <Button
              variant="outline"
              className="flex-1"
              disabled={reloading}
              onPress={() => setDismissedId(update.id)}
            >
              <Text className="text-sm font-medium text-foreground">下次再说</Text>
            </Button>
            <Button
              className="flex-1"
              disabled={reloading}
              onPress={() => void handleRestart()}
            >
              <Text className="text-sm font-semibold text-primary-foreground">
                {reloading ? '正在重启...' : '立即重启'}
              </Text>
            </Button>
          </View>
        </View>
      </View>
    </Modal>
  );
}

export function OtaUpdateSettingsCard() {
  const [phase, setPhase] = useState<'idle' | 'checking' | 'up_to_date' | 'downloading' | 'ready' | 'error'>('idle');
  const [statusMessage, setStatusMessage] = useState('');
  const [releaseNote, setReleaseNote] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  const { progress, isUpdateDownloaded } = useHotUpdaterProgress();

  if (Platform.OS === 'web') return null;

  const appVersion = hotUpdater.getAppVersion() ?? '1.0';
  const channel = hotUpdater.getChannel();
  const bundleId = hotUpdater.getBundleId();
  const minBundleId = hotUpdater.getMinBundleId();
  const isBaseBundle = !bundleId || bundleId === minBundleId || /^0+(-0+)*$/.test(bundleId);
  const bundleLabel = isBaseBundle ? '内置基线包' : bundleId.slice(0, 8);
  const pct = Math.max(0, Math.min(100, Math.round(progress * 100)));

  const handleCheckUpdate = async () => {
    if (phase === 'checking' || phase === 'downloading') return;
    setPhase('checking');
    setStatusMessage('');
    setReleaseNote(null);
    setManualCheckActive(true);

    let capturedError: unknown = null;
    const unsubscribeError = subscribeHotUpdaterError((err) => {
      capturedError = err;
    });

    try {
      const info = await hotUpdater.checkForUpdate({ updateStrategy: 'appVersion' });
      if (!info) {
        if (capturedError) {
          throw capturedError instanceof Error
            ? capturedError
            : new Error(String(capturedError) || '检查更新失败');
        }
        setPhase(isUpdateDownloaded ? 'ready' : 'up_to_date');
        setStatusMessage(
          isUpdateDownloaded ? '新版本已在后台下载完成，重启即可生效' : '当前已是最新版本'
        );
        return;
      }

      if (info.transitionKind && info.transitionKind !== 'INSTALL') {
        const ok = await info.updateBundle();
        if (!ok) {
          throw new Error('更新状态同步失败，请稍后重试');
        }
        clearPendingOtaUpdate();
        if (info.shouldForceUpdate) {
          await hotUpdater.reload();
          return;
        }
        if (hotUpdater.isUpdateDownloaded()) {
          setPhase('ready');
          setStatusMessage('新版本已下载完成，重启应用即可生效');
        } else {
          setPhase('up_to_date');
          setStatusMessage('当前已是最新版本');
        }
        return;
      }

      setReleaseNote(info.message);
      setPhase('downloading');
      const ok = await info.updateBundle();
      if (!ok) {
        throw new Error('更新包下载失败，请稍后重试');
      }
      clearPendingOtaUpdate();
      if (info.shouldForceUpdate) {
        await hotUpdater.reload();
        return;
      }
      setPhase('ready');
      setStatusMessage('新版本已下载完成，重启应用即可生效');
    } catch (err) {
      setPhase('error');
      setStatusMessage(err instanceof Error ? err.message : '检查更新失败');
    } finally {
      unsubscribeError();
      setManualCheckActive(false);
    }
  };

  const handleReload = async () => {
    if (reloading) return;
    setReloading(true);
    try {
      await hotUpdater.reload();
    } catch {
      setReloading(false);
    }
  };

  const isReady = phase === 'ready' || (phase === 'idle' && isUpdateDownloaded);

  return (
    <Card>
      <CardHeader className="pb-3">
        <View className="flex-row items-center justify-between gap-2">
          <View className="flex-row items-center gap-2">
            <RefreshCw size={17} color="#0284c7" />
            <CardTitle className="text-base">应用版本与热更新</CardTitle>
          </View>
          <Badge variant="outline">{`v${appVersion}`}</Badge>
        </View>
        <CardDescription>
          {`更新通道：${channel} · 当前包：${bundleLabel}`}
        </CardDescription>
      </CardHeader>

      <CardContent className="gap-3">
        {Boolean(releaseNote) && (
          <View className="rounded-lg border border-border bg-secondary/40 px-3 py-2">
            <Text className="text-xs text-foreground">{releaseNote}</Text>
          </View>
        )}

        {phase === 'downloading' && (
          <View className="gap-1.5">
            <Progress value={pct} />
            <Text className="text-xs text-muted-foreground">{`正在下载更新包 (${pct}%)...`}</Text>
          </View>
        )}

        {Boolean(statusMessage) && phase !== 'downloading' && (
          <View className="flex-row items-center gap-1.5">
            {phase !== 'error' && <CheckCircle2 size={15} color="#059669" />}
            <Text
              className={
                phase === 'error'
                  ? 'text-xs text-destructive'
                  : 'text-xs text-emerald-700 dark:text-emerald-400'
              }
            >
              {statusMessage}
            </Text>
          </View>
        )}

        <View className="flex-row items-center gap-2">
          <Button
            variant="outline"
            className="flex-1"
            disabled={phase === 'checking' || phase === 'downloading'}
            onPress={() => void handleCheckUpdate()}
          >
            <View className="flex-row items-center gap-1.5">
              {phase === 'checking' ? (
                <ActivityIndicator size="small" color="#0284c7" />
              ) : (
                <RefreshCw size={14} color="#0284c7" />
              )}
              <Text className="text-sm font-medium text-foreground">
                {phase === 'checking'
                  ? '正在检查...'
                  : phase === 'downloading'
                    ? '下载中...'
                    : '检查更新'}
              </Text>
            </View>
          </Button>

          {isReady && (
            <Button
              className="flex-1"
              disabled={reloading}
              onPress={() => void handleReload()}
            >
              <Text className="text-sm font-semibold text-primary-foreground">
                {reloading ? '正在重启...' : '立即重启应用'}
              </Text>
            </Button>
          )}
        </View>
      </CardContent>
    </Card>
  );
}
