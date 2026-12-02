import type { PickedDocument, PickedImage } from '~/lib/media-adapter.types';

const MAX_RAW_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_PASSTHROUGH_BYTES = 700 * 1024;
const MAX_IMAGE_DIMENSION = 1600;
const IMAGE_EXTENSION_RE = /\.(png|jpe?g|webp|gif)$/i;

export function isSupportedImageFile(file: File): boolean {
  if (file.type && file.type.toLowerCase().startsWith('image/')) {
    return /^image\/(png|jpe?g|webp|gif)$/i.test(file.type);
  }
  return IMAGE_EXTENSION_RE.test(file.name || '');
}

export function extractImageFilesFromDataTransfer(dt: DataTransfer | null | undefined): File[] {
  if (!dt) return [];
  const collected: File[] = [];
  const seen = new Set<string>();

  const pushUnique = (f: File | null) => {
    if (!f || !isSupportedImageFile(f)) return;
    const key = `${f.name}:${f.size}:${f.type}`;
    if (seen.has(key)) return;
    seen.add(key);
    collected.push(f);
  };

  if (dt.items && dt.items.length > 0) {
    for (const item of Array.from(dt.items)) {
      if (item.kind === 'file') pushUnique(item.getAsFile());
    }
  }
  if (collected.length === 0 && dt.files && dt.files.length > 0) {
    for (const file of Array.from(dt.files)) {
      pushUnique(file);
    }
  }
  return collected;
}

export async function prepareImageForUpload(file: PickedImage['file']): Promise<PickedImage['file']> {
  if (typeof File === 'undefined' || !(file instanceof File)) return file;
  if (file.size > MAX_RAW_IMAGE_BYTES) {
    throw new Error(`图片「${file.name || 'clipboard'}」超过 15 MB 上限`);
  }
  if (file.type === 'image/gif' || file.size <= MAX_PASSTHROUGH_BYTES) return file;
  if (typeof document === 'undefined' || typeof createImageBitmap === 'undefined') return file;

  try {
    const bitmap = await createImageBitmap(file);
    const longest = Math.max(bitmap.width, bitmap.height);
    const scale = longest > MAX_IMAGE_DIMENSION ? MAX_IMAGE_DIMENSION / longest : 1;
    const targetW = Math.max(1, Math.round(bitmap.width * scale));
    const targetH = Math.max(1, Math.round(bitmap.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      bitmap.close();
      return file;
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(bitmap, 0, 0, targetW, targetH);
    bitmap.close();

    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.86));
    if (!blob) return file;
    if (blob.size >= file.size && scale === 1) return file;

    const baseName = (file.name || 'handwriting').replace(/\.[^.]+$/, '');
    return new File([blob], `${baseName}.jpg`, { type: 'image/jpeg' });
  } catch {
    return file;
  }
}

function pickFromHtmlInput(accept: string, multiple: boolean): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.style.display = 'none';
    document.body.appendChild(input);

    const cleanup = () => {
      input.remove();
    };

    input.onchange = () => {
      const files = Array.from(input.files ?? []);
      cleanup();
      resolve(files);
    };
    input.oncancel = () => {
      cleanup();
      resolve([]);
    };
    input.click();
  });
}

export async function pickDocuments(): Promise<PickedDocument[]> {
  const files = await pickFromHtmlInput('.md,.txt,.docx,.pdf,.zip', true);
  return files.map((file) => ({
    file,
    name: file.name,
    size: file.size,
  }));
}

export async function pickImages(source: 'library' | 'camera' = 'library'): Promise<PickedImage[]> {
  const files = await pickFromHtmlInput('image/png,image/jpeg,image/webp,image/gif', source === 'library');
  return files.map((file) => ({
    file,
    name: file.name || 'image.png',
  }));
}

export async function exportTextFile(
  filename: string,
  content: string,
  mimeType = 'text/plain;charset=utf-8'
): Promise<void> {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

export async function downloadProtectedFile(
  url: string,
  filename: string,
  headers: Record<string, string>,
  includeCredentials = false
): Promise<void> {
  const res = await fetch(url, {
    credentials: includeCredentials ? 'include' : 'omit',
    headers,
  });
  if (!res.ok) throw new Error(`导出失败 (${res.status})`);
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objectUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(objectUrl);
}
