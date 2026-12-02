import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Platform,
  Pressable,
  View,
} from 'react-native';
import { ImagePlus, Send, X } from 'lucide-react-native';
import { Textarea } from '~/components/ui/textarea';
import { getAuthHeaders, type UploadableFile } from '~/lib/api';
import {
  extractImageFilesFromDataTransfer,
  pickImages,
  prepareImageForUpload,
} from '~/lib/media-adapter';
import { cn } from '~/lib/utils';

export interface PendingChatImage {
  id: string;
  previewUri: string;
  uploadedUrl?: string;
  uploading: boolean;
  error?: string;
}

const MAX_CHAT_IMAGES = 10;

/**
 * Manages temporary image uploads (picker + Web clipboard paste) for chat composers.
 */
export function useChatImageAttachments(
  supportsVision: boolean,
  uploadAsset: (file: UploadableFile) => Promise<{ asset: { url: string } }>
) {
  const [pendingImages, setPendingImages] = useState<PendingChatImage[]>([]);
  const pendingImagesRef = useRef<PendingChatImage[]>([]);
  pendingImagesRef.current = pendingImages;
  const uploadRef = useRef(uploadAsset);
  uploadRef.current = uploadAsset;

  const addImageFiles = useCallback(
    async (files: Array<{ file: UploadableFile; previewUri?: string }>) => {
      if (!supportsVision || files.length === 0) return;
      const remaining = Math.max(0, MAX_CHAT_IMAGES - pendingImagesRef.current.length);
      if (remaining === 0) return;
      for (const item of files.slice(0, remaining)) {
        const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
        const fallbackPreview =
          item.previewUri ??
          (typeof File !== 'undefined' && item.file instanceof File
            ? URL.createObjectURL(item.file)
            : (item.file as { uri: string }).uri);

        setPendingImages((prev) => [
          ...prev,
          { id, previewUri: fallbackPreview, uploading: true },
        ]);
        try {
          const prepared = await prepareImageForUpload(item.file);
          const res = await uploadRef.current(prepared);
          setPendingImages((prev) =>
            prev.map((img) =>
              img.id === id ? { ...img, uploadedUrl: res.asset.url, uploading: false } : img
            )
          );
        } catch (err) {
          setPendingImages((prev) =>
            prev.map((img) =>
              img.id === id
                ? {
                    ...img,
                    uploading: false,
                    error: err instanceof Error ? err.message : '上传失败',
                  }
                : img
            )
          );
        }
      }
    },
    [supportsVision]
  );

  const pickAndAddImages = useCallback(async () => {
    try {
      const picked = await pickImages('library');
      if (picked.length > 0) {
        await addImageFiles(picked.map((p) => ({ file: p.file })));
      }
    } catch {
      // user cancelled picker
    }
  }, [addImageFiles]);

  const removeImage = useCallback((id: string) => {
    setPendingImages((prev) => prev.filter((item) => item.id !== id));
  }, []);

  return {
    pendingImages,
    setPendingImages,
    addImageFiles,
    pickAndAddImages,
    removeImage,
  };
}

export function ChatComposer({
  draft,
  onChangeDraft,
  onSend,
  placeholder,
  isGenerating,
  sendDisabled,
  supportsVision = false,
  pendingImages = [],
  onPickImage,
  onPasteImageFiles,
  onRemoveImage,
}: {
  draft: string;
  onChangeDraft: (text: string) => void;
  onSend: () => void;
  placeholder: string;
  isGenerating: boolean;
  sendDisabled?: boolean;
  supportsVision?: boolean;
  pendingImages?: PendingChatImage[];
  onPickImage?: () => void;
  onPasteImageFiles?: (files: File[]) => void;
  onRemoveImage?: (id: string) => void;
}) {
  const authHeaders = useMemo(() => getAuthHeaders(), []);
  const stillUploading = pendingImages.some((img) => img.uploading);
  const hasReadyImages = pendingImages.some((img) => Boolean(img.uploadedUrl));
  const disabled = Boolean(
    sendDisabled || isGenerating || stillUploading || (!draft.trim() && !hasReadyImages)
  );

  return (
    <View className="gap-2">
      {pendingImages.length > 0 && (
        <View className="flex-row flex-wrap gap-2">
          {pendingImages.map((img) => (
            <View
              key={img.id}
              className="relative h-14 w-14 rounded-lg border border-border overflow-hidden bg-white"
            >
              <Image
                source={{ uri: img.previewUri, headers: authHeaders }}
                className="w-full h-full"
                resizeMode="cover"
              />
              {img.uploading && (
                <View className="absolute inset-0 bg-black/45 items-center justify-center">
                  <ActivityIndicator size="small" color="#ffffff" />
                </View>
              )}
              {onRemoveImage && (
                <Pressable
                  onPress={() => onRemoveImage(img.id)}
                  className="absolute top-0.5 right-0.5 h-4 w-4 rounded-full bg-black/70 items-center justify-center"
                >
                  <X size={10} color="#ffffff" />
                </Pressable>
              )}
            </View>
          ))}
        </View>
      )}

      <View
        className="flex-row items-end gap-2 rounded-xl border border-input bg-background px-2.5 py-1.5"
        {...(Platform.OS === 'web' && onPasteImageFiles
          ? ({
              onPaste: (e: unknown) => {
                const ev = e as {
                  clipboardData?: DataTransfer;
                  preventDefault?: () => void;
                  stopPropagation?: () => void;
                };
                const files = extractImageFilesFromDataTransfer(ev.clipboardData);
                if (files.length === 0) return;
                ev.preventDefault?.();
                ev.stopPropagation?.();
                onPasteImageFiles(files);
              },
            } as Record<string, unknown>)
          : {})}
      >
        {supportsVision && onPickImage && (
          <Pressable
            onPress={onPickImage}
            accessibilityLabel="添加图片"
            className="p-1.5 rounded-lg active:bg-accent mb-0.5"
          >
            <ImagePlus size={18} color="#0284c7" />
          </Pressable>
        )}
        <Textarea
          value={draft}
          onChangeText={onChangeDraft}
          placeholder={placeholder}
          className="flex-1 min-h-[38px] max-h-24 border-0 bg-transparent px-1 py-1.5 text-sm"
          onKeyPress={
            Platform.OS === 'web'
              ? (e) => {
                  const nativeEvent = e.nativeEvent as unknown as {
                    key?: string;
                    shiftKey?: boolean;
                  };
                  if (nativeEvent.key === 'Enter' && !nativeEvent.shiftKey) {
                    (e as unknown as { preventDefault?: () => void }).preventDefault?.();
                    if (!disabled) onSend();
                  }
                }
              : undefined
          }
        />
        <Pressable
          disabled={disabled}
          onPress={onSend}
          className={cn(
            'h-8 w-8 rounded-lg bg-primary items-center justify-center mb-0.5',
            disabled && 'opacity-40'
          )}
        >
          {isGenerating ? (
            <ActivityIndicator size="small" color="#ffffff" />
          ) : (
            <Send size={15} color="#ffffff" />
          )}
        </Pressable>
      </View>
    </View>
  );
}
