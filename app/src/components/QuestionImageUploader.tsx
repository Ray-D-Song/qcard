import React, { useCallback, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Image, Platform, Pressable, View } from 'react-native';
import { Camera, ImagePlus, X, ZoomIn } from 'lucide-react-native';
import { ImageLightbox } from '~/components/ImageLightbox';
import { Text } from '~/components/ui/text';
import { api, getAuthHeaders, resolveAssetUrl, type UploadableFile } from '~/lib/api';
import {
  extractImageFilesFromDataTransfer,
  pickImages,
  prepareImageForUpload,
} from '~/lib/media-adapter';
import { cn } from '~/lib/utils';

interface QuestionImageUploaderProps {
  projectId: string;
  images: string[];
  onChange: (nextImages: string[]) => void;
  variant?: 'default' | 'compact';
  maxImages?: number;
}

export function QuestionImageUploader({
  projectId,
  images,
  onChange,
  variant = 'default',
  maxImages = 4,
}: QuestionImageUploaderProps) {
  const imagesRef = useRef(images);
  imagesRef.current = images;

  const [isDragging, setIsDragging] = useState(false);
  const [uploadingCount, setUploadingCount] = useState(0);
  const [error, setError] = useState('');
  const [previewSrc, setPreviewSrc] = useState<string | null>(null);
  const authHeaders = useMemo(() => getAuthHeaders(), []);

  const uploadBatch = useCallback(
    async (files: UploadableFile[]) => {
      if (files.length === 0) return;
      const remaining = maxImages - imagesRef.current.length;
      if (remaining <= 0) {
        setError(`单题最多上传 ${maxImages} 张图片`);
        return;
      }
      const batch = files.slice(0, remaining);
      setError('');
      setUploadingCount((n) => n + batch.length);
      try {
        for (const rawFile of batch) {
          const prepared = await prepareImageForUpload(rawFile);
          const res = await api.uploadProjectAsset(projectId, prepared);
          const next = Array.from(new Set([...imagesRef.current, res.asset.url])).slice(
            0,
            maxImages
          );
          imagesRef.current = next;
          onChange(next);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : '图片上传失败');
      } finally {
        setUploadingCount((n) => Math.max(0, n - batch.length));
      }
    },
    [projectId, maxImages, onChange]
  );

  const handlePick = async (source: 'library' | 'camera') => {
    try {
      const picked = await pickImages(source);
      if (picked.length > 0) {
        await uploadBatch(picked.map((p) => p.file));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '选择图片失败');
    }
  };

  const webDropHandlers =
    Platform.OS === 'web'
      ? {
          onPaste: (e: unknown) => {
            const clip = (e as { clipboardData?: DataTransfer; preventDefault?: () => void; stopPropagation?: () => void });
            const files = extractImageFilesFromDataTransfer(clip.clipboardData);
            if (files.length === 0) return;
            clip.preventDefault?.();
            clip.stopPropagation?.();
            void uploadBatch(files);
          },
          onDragOver: (e: unknown) => {
            const ev = e as { preventDefault?: () => void };
            ev.preventDefault?.();
            setIsDragging(true);
          },
          onDragLeave: () => setIsDragging(false),
          onDrop: (e: unknown) => {
            const ev = e as { dataTransfer?: DataTransfer; preventDefault?: () => void; stopPropagation?: () => void };
            ev.preventDefault?.();
            ev.stopPropagation?.();
            setIsDragging(false);
            const files = extractImageFilesFromDataTransfer(ev.dataTransfer);
            if (files.length > 0) void uploadBatch(files);
          },
        }
      : {};

  return (
    <View className="gap-2" {...(webDropHandlers as Record<string, unknown>)}>
      {images.length > 0 && (
        <View className="flex-row flex-wrap gap-2">
          {images.map((url) => (
            <View
              key={url}
              className="relative h-20 w-20 rounded-xl border border-border bg-white overflow-hidden"
            >
              <Pressable onPress={() => setPreviewSrc(url)} className="w-full h-full">
                <Image
                  source={{ uri: resolveAssetUrl(url), headers: authHeaders }}
                  className="w-full h-full"
                  resizeMode="cover"
                />
                <View className="absolute bottom-1 left-1 rounded-full bg-black/50 p-1">
                  <ZoomIn size={11} color="#ffffff" />
                </View>
              </Pressable>
              <Pressable
                accessibilityLabel="删除图片"
                onPress={() => onChange(images.filter((item) => item !== url))}
                className="absolute top-1 right-1 h-5 w-5 rounded-full bg-black/65 items-center justify-center"
              >
                <X size={12} color="#ffffff" />
              </Pressable>
            </View>
          ))}
        </View>
      )}

      {images.length < maxImages && (
        <View className="flex-row flex-wrap gap-2">
          <Pressable
            onPress={() => void handlePick('library')}
            className={cn(
              'flex-1 min-w-[200px] rounded-xl border border-dashed flex-row items-center gap-2',
              variant === 'compact' ? 'px-3 py-2' : 'px-3.5 py-2.5',
              isDragging
                ? 'border-primary bg-primary/10'
                : 'border-border bg-secondary/40 active:bg-secondary'
            )}
          >
            {uploadingCount > 0 ? (
              <ActivityIndicator size="small" color="#0284c7" />
            ) : (
              <ImagePlus size={15} color="#0284c7" />
            )}
            <Text className="text-xs text-muted-foreground flex-1" numberOfLines={1}>
              {uploadingCount > 0
                ? `正在上传手写图片（${uploadingCount}）...`
                : Platform.OS === 'web'
                  ? variant === 'compact'
                    ? '附手写演算图（点击上传、拖拽或 Ctrl+V）'
                    : '上传手写解答图片（点击选择、拖拽或 Ctrl+V 粘贴）'
                  : '从相册添加手写答题图片'}
            </Text>
          </Pressable>

          {Platform.OS !== 'web' && (
            <Pressable
              onPress={() => void handlePick('camera')}
              className="rounded-xl border border-dashed border-border bg-secondary/40 px-3 py-2.5 flex-row items-center gap-1.5 active:bg-secondary"
            >
              <Camera size={15} color="#0284c7" />
              <Text className="text-xs font-medium text-foreground">拍照</Text>
            </Pressable>
          )}
        </View>
      )}

      {Boolean(error) && <Text className="text-xs text-destructive">{error}</Text>}
      <ImageLightbox src={previewSrc} onClose={() => setPreviewSrc(null)} title="手写作答图片预览" />
    </View>
  );
}
