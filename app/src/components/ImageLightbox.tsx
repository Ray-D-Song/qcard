import React, { useMemo } from 'react';
import { Image, Modal, Pressable, View } from 'react-native';
import { X } from 'lucide-react-native';
import { Text } from '~/components/ui/text';
import { getAuthHeaders, resolveAssetUrl } from '~/lib/api';

interface ImageLightboxProps {
  src: string | null;
  onClose: () => void;
  title?: string;
}

export function ImageLightbox({ src, onClose, title = '图片预览' }: ImageLightboxProps) {
  const authHeaders = useMemo(() => getAuthHeaders(), []);
  const fullUri = src ? resolveAssetUrl(src) : '';

  return (
    <Modal visible={Boolean(src)} transparent animationType="fade" onRequestClose={onClose}>
      <View className="flex-1 bg-black/80 items-center justify-center p-4">
        <View className="w-full max-w-2xl rounded-2xl border border-border bg-card overflow-hidden">
          <View className="flex-row items-center justify-between px-4 py-3 border-b border-border">
            <Text className="text-sm font-medium text-foreground">{title}</Text>
            <Pressable onPress={onClose} className="p-1.5 rounded-lg active:bg-accent">
              <X size={18} color="#64748b" />
            </Pressable>
          </View>
          {Boolean(fullUri) && (
            <View className="bg-slate-50 dark:bg-slate-900 p-3 items-center justify-center">
              <Image
                source={{ uri: fullUri, headers: authHeaders }}
                className="w-full h-96 rounded-lg"
                resizeMode="contain"
              />
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}
