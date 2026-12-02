import type { UploadableFile } from '~/lib/api';

export interface PickedDocument {
  file: UploadableFile;
  name: string;
  size: number;
}

export interface PickedImage {
  file: UploadableFile;
  name: string;
}
