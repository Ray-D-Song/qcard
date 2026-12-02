import { Share } from 'react-native';
import { errorCodes, isErrorWithCode, pick, types } from '@react-native-documents/picker';
import ReactNativeBlobUtil from 'react-native-blob-util';
import { launchCamera, launchImageLibrary } from 'react-native-image-picker';
import type { PickedDocument, PickedImage } from '~/lib/media-adapter.types';

export function isSupportedImageFile(): boolean {
  return true;
}

export function extractImageFilesFromDataTransfer(_dt?: DataTransfer | null): File[] {
  return [];
}

export async function prepareImageForUpload(file: PickedImage['file']): Promise<PickedImage['file']> {
  return file;
}

export async function pickDocuments(): Promise<PickedDocument[]> {
  try {
    const picked = await pick({
      type: [types.allFiles],
      allowMultiSelection: true,
    });
    return picked
      .filter((item) => Boolean(item.uri))
      .map((item) => ({
        file: {
          uri: item.uri,
          name: item.name || 'document',
          type: item.type || 'application/octet-stream',
        },
        name: item.name || 'document',
        size: item.size ?? 0,
      }));
  } catch (err) {
    if (isErrorWithCode(err) && err.code === errorCodes.OPERATION_CANCELED) {
      return [];
    }
    throw err;
  }
}

export async function pickImages(source: 'library' | 'camera' = 'library'): Promise<PickedImage[]> {
  const res =
    source === 'camera'
      ? await launchCamera({
          mediaType: 'photo',
          maxWidth: 1600,
          maxHeight: 1600,
          quality: 0.8,
        })
      : await launchImageLibrary({
          mediaType: 'photo',
          selectionLimit: 4,
          maxWidth: 1600,
          maxHeight: 1600,
          quality: 0.8,
        });

  if (res.didCancel) return [];
  if (res.errorCode) {
    throw new Error(res.errorMessage || '选择图片失败');
  }

  return (res.assets ?? [])
    .filter((asset) => Boolean(asset.uri))
    .map((asset, idx) => {
      const name = asset.fileName || `handwriting-${idx + 1}.jpg`;
      return {
        file: {
          uri: asset.uri!,
          name,
          type: asset.type || 'image/jpeg',
        },
        name,
      };
    });
}

export async function exportTextFile(
  filename: string,
  content: string,
  _mimeType = 'text/plain;charset=utf-8'
): Promise<void> {
  const safeName = filename.replace(/[/\\]/g, '_');
  const targetPath = `${ReactNativeBlobUtil.fs.dirs.CacheDir}/${safeName}`;
  await ReactNativeBlobUtil.fs.writeFile(targetPath, content, 'utf8');
  await Share.share({
    title: safeName,
    url: `file://${targetPath}`,
    message: safeName,
  });
}

export async function downloadProtectedFile(
  url: string,
  filename: string,
  headers: Record<string, string>,
  _includeCredentials = false
): Promise<void> {
  const safeName = filename.replace(/[/\\]/g, '_');
  const targetPath = `${ReactNativeBlobUtil.fs.dirs.CacheDir}/${safeName}`;
  const res = await ReactNativeBlobUtil.config({ path: targetPath }).fetch('GET', url, headers);
  const status = res.info().status;
  if (status < 200 || status >= 300) {
    throw new Error(`导出失败 (${status})`);
  }
  await Share.share({
    title: safeName,
    url: `file://${targetPath}`,
    message: safeName,
  });
}
