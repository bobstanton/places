import { parseVectorLayers } from 'places-shared/overlay';
import { DIRECTORY_LIMIT, EDITABLE, HEADER_SIZE, readHeader, writeHeader } from '../workers/PmtilesHeader';
import { gzipSync, gunzipSync } from 'fflate';
import { Compression, TileType, type Header } from 'pmtiles';
import { isRecord } from 'places-shared/utils';

export function parseArchiveMetadata(text: string, type: TileType = TileType.Mvt): Record<string, unknown> {
  const metadata: unknown = JSON.parse(text);

  if (!isRecord(metadata)) throw new Error('Expected a JSON object.');
  if (type !== TileType.Mvt && type !== TileType.Mlt) return metadata;
  parseVectorLayers(metadata.vector_layers, 'edit');
  return metadata;
}

export function replaceArchiveMetadata(input: ArrayBuffer, original: unknown, metadata: Record<string, unknown>): ArrayBuffer {
  const bytes = new Uint8Array(input);

  const header = readHeader(input);
  const compression = header.internalCompression;

  if (compression !== Compression.Gzip && compression !== Compression.None) throw new Error('Unsupported metadata compression.');
  const start = header.jsonMetadataOffset;
  const end = start + header.jsonMetadataLength;
  const sections = [
    { slot: 'rootDirectoryOffset' as const, offset: header.rootDirectoryOffset, length: header.rootDirectoryLength },
    { slot: 'leafDirectoryOffset' as const, offset: header.leafDirectoryOffset, length: header.leafDirectoryLength ?? 0 },
    { slot: 'tileDataOffset' as const, offset: header.tileDataOffset, length: header.tileDataLength ?? 0 },
  ];

  if (start < HEADER_SIZE || end > bytes.length || sections.some(({ offset, length }) =>
    length && (offset < HEADER_SIZE || offset + length > bytes.length || (offset < end && offset + length > start)))) {
    throw new Error('Invalid PMTiles section offsets.');
  }
  const stored = bytes.subarray(start, end);
  const current: unknown = JSON.parse(new TextDecoder().decode(compression === Compression.Gzip ? gunzipSync(stored) : stored));

  if (JSON.stringify(current) !== JSON.stringify(original)) throw new Error('Archive metadata changed on disk.');
  const json = new TextEncoder().encode(JSON.stringify(metadata));
  const encoded = compression === Compression.Gzip ? gzipSync(json, { mtime: 0 }) : json;
  const delta = encoded.length - stored.length;
  const relocate = header.rootDirectoryOffset >= end && header.rootDirectoryOffset + header.rootDirectoryLength + delta > DIRECTORY_LIMIT;
  const output = new Uint8Array(bytes.length + (relocate ? encoded.length : delta));
  const view = new DataView(output.buffer);


  output.set(bytes.subarray(0, start));
  if (relocate) {
    output.set(bytes.subarray(end), end);
    output.set(encoded, bytes.length);
    writeHeader(view, { jsonMetadataOffset: bytes.length });
  } else {
    output.set(encoded, start);
    output.set(bytes.subarray(end), start + encoded.length);
    for (const { slot, offset } of sections) {
      if (offset >= end) writeHeader(view, { [slot]: offset + delta });
    }
  }
  writeHeader(view, { jsonMetadataLength: encoded.length });

  return output.buffer;
}

export function replaceArchiveCenter(input: ArrayBuffer, original: Header, text: string): ArrayBuffer {
  const value: unknown = JSON.parse(text);
  const current = readHeader(input);
  const disk = new Map(Object.entries(current));

  if (Object.entries(original).some(([key, entry]) => key !== 'etag' && disk.get(key) !== entry)) {
    throw new Error('Archive header changed on disk.');
  }
  if (!isRecord(value)) throw new Error('Expected a JSON object.');
  const editable = new Set<string>(EDITABLE);
  const fields = new Map(Object.entries(original).filter(([, entry]) => entry !== undefined));

  if (Object.keys(value).some(key => !fields.has(key)) ||
    [...fields].some(([key, entry]) => !editable.has(key) && value[key] !== entry)) {
    throw new Error(`Only ${EDITABLE.join(', ')} can be edited.`);
  }
  const { centerLat, centerLon, centerZoom } = value;

  if (typeof centerLat !== 'number' || Math.abs(centerLat) > 90 || typeof centerLon !== 'number' || Math.abs(centerLon) > 180 ||
    typeof centerZoom !== 'number' || !Number.isInteger(centerZoom) || centerZoom < current.minZoom || centerZoom > current.maxZoom) {
    throw new Error(`Set a valid center and a whole zoom from ${current.minZoom} to ${current.maxZoom}.`);
  }
  writeHeader(new DataView(input), { centerLat, centerLon, centerZoom });
  return input;
}
