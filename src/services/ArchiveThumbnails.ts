import type { App } from 'obsidian';
import type { MapPlace } from 'places-shared/place';
import { DEFAULT_ICON_IMAGE_QUALITY, ensureMarkerPictureImage, markerPictureImageId, withMarkerPicture } from 'places-shared/map';
import { resolveLocalFile } from 'places-shared/obsidian/utils';
import { createElement, bytesToBase64, fnvHash64 } from 'places-shared/utils';
import type { ArchivePoint, ArchiveThumbnail } from '../workers/MapArchive';

export const picturePlaces = new WeakMap<object, MapPlace>();

export async function includeThumbnails(app: App, points: ArchivePoint[], host: HTMLElement, signal: AbortSignal) {
  const images: Record<string, ArchiveThumbnail> = {};
  const ids = new Map<string, string>();
  const quality = DEFAULT_ICON_IMAGE_QUALITY;
  const canvas = host.ownerDocument.adoptNode(createElement(null, 'canvas'));
  const output: ArchivePoint[] = [];
  let bytes = 0;

  for (const point of points) {
    signal.throwIfAborted();
    const place = picturePlaces.get(point);
    const local = place?.iconImage && resolveLocalFile(app, place.iconImage, place.filePath);

    if (!place || !local || !local.file) {
      output.push(point);
      continue;
    }
    const key = markerPictureImageId(local.url, place.iconStyle, quality);

    if (!ids.has(key)) {
      await withMarkerPicture(local.url, quality.decodePx, () => {
        signal.throwIfAborted();
        ensureMarkerPictureImage({
          hasImage: () => false,
          addImage: (_, { data, width, height }) => {
            if (width > 512 || height > 512) throw new Error('Marker image exceeds 512 pixels.');
            const pixels = bytesToBase64(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
            const id = 'places-thumbnail-' + fnvHash64(width + 'x' + height + pixels);

            if (!images[id]) bytes += pixels.length;
            if (bytes > 16 * 1024 * 1024) throw new Error('Marker images exceed 16 MiB.');
            images[id] = { width, height, pixels };
            ids.set(key, id);
          },
        }, local.url, place.iconStyle, { createCanvas: () => canvas, pixelRatio: 1 }, quality);
      });
    }
    const glyphImage = ids.get(key);

    if (!glyphImage) throw new Error('Could not render marker image for ' + place.name);
    output.push({ ...point, fields: { ...point.fields, glyphImage } });
  }
  return { points: output, images };
}
