import { File } from 'expo-file-system';
import { ImageManipulator, SaveFormat } from 'expo-image-manipulator';

import { pixels, type Selection } from './photo-crop';

export type Photo = { uri: string; width: number; height: number; base64: string; mimeType: 'image/jpeg' };

const LONG_EDGE = 2048;

/** Re-encodes any photo the phone can open, HEIC included, as an upright JPEG that photo reading accepts. */
export async function toJpeg(uri: string, selection?: Selection): Promise<Photo> {
  const picked = ImageManipulator.manipulate(uri);
  const original = await picked.renderAsync();
  const area = selection ? pixels(selection, original.width, original.height) : original;
  const long = Math.max(area.width, area.height);
  const editing = selection || long > LONG_EDGE ? ImageManipulator.manipulate(original) : null;
  let image = original;
  try {
    if (selection) editing?.crop(pixels(selection, original.width, original.height));
    if (long > LONG_EDGE) editing?.resize(area.width >= area.height ? { width: LONG_EDGE } : { height: LONG_EDGE });
    if (editing) image = await editing.renderAsync();
    const saved = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.7, base64: true });
    if (!saved.base64) throw new Error('photo was not encoded');
    return { uri: saved.uri, width: saved.width, height: saved.height, base64: saved.base64, mimeType: 'image/jpeg' };
  } finally {
    if (image !== original) image.release();
    editing?.release(); original.release(); picked.release();
  }
}

export async function jpegData(uri: string): Promise<{ data: string; mimeType: string }> {
  const photo = await toJpeg(uri);
  const file = new File(photo.uri);
  if (file.exists) file.delete();
  return { data: photo.base64, mimeType: photo.mimeType };
}

export async function statementData(asset: { uri: string; name: string; mimeType?: string | null }): Promise<{ data: string; mimeType: string }> {
  if (asset.mimeType === 'application/pdf' || asset.name.toLowerCase().endsWith('.pdf')) return { data: await new File(asset.uri).base64(), mimeType: 'application/pdf' };
  return jpegData(asset.uri);
}
