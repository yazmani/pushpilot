import { Pushbullet } from '@/core/pushbullet/client';
import type { TextFile } from '@/core/pushbullet/types';
import * as store from '@/core/storage/store';

/** Carriers commonly turn away picture messages much over 1 MB. */
export const MMS_MAX_BYTES = 1_000_000;
const MAX_SIDE = 1600;

/** The size to draw a w×h image at so its longer side is at most `max` (never enlarged). */
export function fitWithin(width: number, height: number, max: number) {
  const scale = Math.min(1, max / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/**
 * The photo as is when it's small enough for a picture message; otherwise a
 * JPEG copy that is (an animated GIF keeps only its first frame).
 */
export async function shrinkForText(file: File): Promise<File> {
  if (file.size <= MMS_MAX_BYTES) return file;
  const bitmap = await createImageBitmap(file);
  let side = MAX_SIDE;
  let blob: Blob = file;
  try {
    for (let i = 0; i < 4; i++) {
      const { width, height } = fitWithin(bitmap.width, bitmap.height, side);
      const canvas = new OffscreenCanvas(width, height);
      const ctx = canvas.getContext('2d')!;
      // JPEG has no transparency: put see-through parts on white, not black.
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(bitmap, 0, 0, width, height);
      blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.82 });
      if (blob.size <= MMS_MAX_BYTES) break;
      side = Math.round(side * 0.75);
    }
  } finally {
    bitmap.close();
  }
  return new File([blob], `${file.name.replace(/\.\w+$/, '') || 'photo'}.jpg`, { type: 'image/jpeg' });
}

/** Uploads a photo for a text, shrunk if needed, and returns what `sms.send` takes. */
export async function uploadForText(photo: File): Promise<TextFile> {
  const file = await shrinkForText(photo);
  const { token, e2eKey } = await store.getMany(['token', 'e2eKey']);
  const uploaded = await new Pushbullet(token!, e2eKey).upload(file, file.name || 'photo.jpg');
  return { url: uploaded.file_url, type: uploaded.file_type };
}
