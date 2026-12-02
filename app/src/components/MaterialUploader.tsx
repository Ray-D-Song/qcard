import { SUPPORTED_UPLOAD_EXTENSIONS } from '@qcard/shared';
import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Platform, Pressable, View } from 'react-native';
import { CheckCircle2, FileArchive, Upload, XCircle } from 'lucide-react-native';
import { Progress } from '~/components/ui/progress';
import { Text } from '~/components/ui/text';
import { api } from '~/lib/api';
import { pickDocuments } from '~/lib/media-adapter';
import type { PickedDocument } from '~/lib/media-adapter.types';
import { cn } from '~/lib/utils';

interface FileTaskState {
  id: string;
  filename: string;
  size: number;
  status: 'queued' | 'uploading' | 'processing' | 'done' | 'error';
  percent: number;
  detail: string;
}

interface MaterialUploaderProps {
  projectId: string;
  compact?: boolean;
  onUploaded: () => Promise<void> | void;
  onError?: (msg: string) => void;
}

function formatBytes(bytes: number): string {
  if (!bytes) return '未知大小';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function isSupportedFile(filename: string): boolean {
  const lower = filename.toLowerCase();
  return SUPPORTED_UPLOAD_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export function MaterialUploader({
  projectId,
  compact = false,
  onUploaded,
  onError,
}: MaterialUploaderProps) {
  const [isDragging, setIsDragging] = useState(false);
  const [tasks, setTasks] = useState<FileTaskState[]>([]);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    const hasProcessing = tasks.some((t) => t.status === 'processing');
    if (!hasProcessing) return;
    const timer = setInterval(() => {
      setTasks((prev) =>
        prev.map((t) =>
          t.status === 'processing' && t.percent < 95
            ? { ...t, percent: Math.min(95, t.percent + 2) }
            : t
        )
      );
    }, 350);
    return () => clearInterval(timer);
  }, [tasks]);

  const processDocuments = async (picked: PickedDocument[]) => {
    if (picked.length === 0 || running) return;
    const unsupported = picked.filter((d) => !isSupportedFile(d.name));
    const validDocs = picked.filter((d) => isSupportedFile(d.name));

    if (unsupported.length > 0) {
      onError?.(
        `已忽略不支持的文件：${unsupported.map((d) => d.name).join('、')}（支持 .md / .txt / .docx / .pdf / .zip）`
      );
    } else {
      onError?.('');
    }

    if (validDocs.length === 0) return;

    const initialTasks: FileTaskState[] = validDocs.map((doc, idx) => ({
      id: `${Date.now()}-${idx}-${doc.name}`,
      filename: doc.name,
      size: doc.size,
      status: 'queued',
      percent: 0,
      detail: '等待处理...',
    }));

    setTasks(initialTasks);
    setRunning(true);

    const updateTask = (id: string, patch: Partial<FileTaskState>) => {
      setTasks((prev) => prev.map((item) => (item.id === id ? { ...item, ...patch } : item)));
    };

    let anySuccess = false;
    for (let i = 0; i < validDocs.length; i++) {
      const doc = validDocs[i]!;
      const taskId = initialTasks[i]!.id;
      const isZip = doc.name.toLowerCase().endsWith('.zip');

      updateTask(taskId, {
        status: 'uploading',
        percent: 5,
        detail: `正在上传 (${formatBytes(doc.size)})`,
      });

      try {
        const res = await api.uploadDocuments(projectId, [doc.file], (info) => {
          if (info.phase === 'uploading') {
            const barPercent = Math.max(5, Math.round(info.uploadPercent * 0.65));
            updateTask(taskId, {
              status: 'uploading',
              percent: barPercent,
              detail: `正在上传 ${info.uploadPercent}% (${formatBytes(info.loaded)} / ${formatBytes(info.total)})`,
            });
          } else {
            updateTask(taskId, {
              status: 'processing',
              percent: 70,
              detail: isZip
                ? '上传完成，正在解压文档、托管图片并构建知识分块...'
                : '上传完成，正在解析文档内容并构建知识分块...',
            });
          }
        });

        const totalChars = res.documents.reduce((sum, d) => sum + d.charCount, 0);
        const totalChunks = res.documents.reduce((sum, d) => sum + d.chunkCount, 0);
        const assetsSuffix = res.assetsCount ? `，${res.assetsCount} 张配图` : '';

        updateTask(taskId, {
          status: 'done',
          percent: 100,
          detail: `完成：${res.documents.length} 份文档（${totalChars.toLocaleString()} 字，${totalChunks} 个分块${assetsSuffix}）`,
        });
        anySuccess = true;
      } catch (err) {
        const message = err instanceof Error ? err.message : '上传或解析失败';
        updateTask(taskId, {
          status: 'error',
          percent: 100,
          detail: message,
        });
        onError?.(message);
      }
    }

    setRunning(false);
    if (anySuccess) {
      await onUploaded();
    }
  };

  const handlePickPress = async () => {
    if (running) return;
    try {
      const picked = await pickDocuments();
      if (picked.length > 0) {
        await processDocuments(picked);
      }
    } catch (err) {
      onError?.(err instanceof Error ? err.message : '选择文件失败');
    }
  };

  const totalPercent =
    tasks.length === 0
      ? 0
      : Math.round(tasks.reduce((sum, t) => sum + t.percent, 0) / tasks.length);

  const activeTask =
    tasks.find((t) => t.status === 'uploading' || t.status === 'processing') ??
    tasks[tasks.length - 1];

  const webDropHandlers =
    Platform.OS === 'web'
      ? {
          onDragOver: (e: unknown) => {
            const ev = e as { preventDefault?: () => void };
            ev.preventDefault?.();
            setIsDragging(true);
          },
          onDragLeave: () => setIsDragging(false),
          onDrop: (e: unknown) => {
            const ev = e as {
              preventDefault?: () => void;
              stopPropagation?: () => void;
              dataTransfer?: DataTransfer;
            };
            ev.preventDefault?.();
            ev.stopPropagation?.();
            setIsDragging(false);
            const files = Array.from(ev.dataTransfer?.files ?? []);
            if (files.length > 0) {
              void processDocuments(
                files.map((file) => ({ file, name: file.name, size: file.size }))
              );
            }
          },
        }
      : {};

  return (
    <View className="gap-3" {...(webDropHandlers as Record<string, unknown>)}>
      <Pressable
        disabled={running}
        onPress={() => void handlePickPress()}
        className={cn(
          'rounded-2xl border-2 border-dashed items-center justify-center',
          compact ? 'px-4 py-5' : 'px-6 py-8',
          isDragging ? 'border-primary bg-primary/10' : 'border-primary/35 bg-card active:bg-secondary/40',
          running && 'opacity-70'
        )}
      >
        <View className="items-center gap-2">
          <Upload size={compact ? 22 : 28} color="#0284c7" />
          <Text className="text-sm font-medium text-foreground text-center">
            {running
              ? `正在处理：${activeTask?.filename ?? '资料'}...`
              : Platform.OS === 'web'
                ? '拖拽文件到此处，或点击选择文件（支持多选）'
                : '点击选择学习资料（支持多选）'}
          </Text>
          <Text className="text-xs text-muted-foreground text-center">
            支持 .docx / .pdf / .md / .txt 与含图 .zip 压缩包
          </Text>
        </View>
      </Pressable>

      {tasks.length > 0 && (
        <View className="rounded-xl border border-border bg-card p-3.5 gap-2.5">
          <View className="flex-row items-center justify-between gap-2">
            <Text className="text-xs font-medium text-foreground flex-1">
              {running ? `正在解析（共 ${tasks.length} 份）` : `处理完成（共 ${tasks.length} 份）`}
            </Text>
            <Text className="text-xs font-semibold text-primary">{totalPercent}%</Text>
          </View>
          <Progress value={totalPercent} />
          <View className="gap-2 pt-1">
            {tasks.map((task) => (
              <View
                key={task.id}
                className="rounded-lg border border-border/70 bg-background px-3 py-2 gap-1"
              >
                <View className="flex-row items-center justify-between gap-2">
                  <View className="flex-row items-center gap-1.5 flex-1 min-w-0">
                    {task.status === 'done' ? (
                      <CheckCircle2 size={14} color="#059669" />
                    ) : task.status === 'error' ? (
                      <XCircle size={14} color="#dc2626" />
                    ) : (
                      <ActivityIndicator size="small" color="#0284c7" />
                    )}
                    <Text className="text-xs font-medium text-foreground flex-1" numberOfLines={1}>
                      {task.filename}
                    </Text>
                  </View>
                  <View className="flex-row items-center gap-1 shrink-0">
                    {task.filename.toLowerCase().endsWith('.zip') && (
                      <FileArchive size={12} color="#64748b" />
                    )}
                    <Text className="text-[11px] text-muted-foreground">{task.percent}%</Text>
                  </View>
                </View>
                <Text
                  className={cn(
                    'text-[11px]',
                    task.status === 'error' ? 'text-destructive' : 'text-muted-foreground'
                  )}
                >
                  {task.detail}
                </Text>
              </View>
            ))}
          </View>
        </View>
      )}
    </View>
  );
}
