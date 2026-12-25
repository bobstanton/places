import { bytesToHeader, type Header } from 'pmtiles';

export const HEADER_SIZE = 127;
export const DIRECTORY_LIMIT = 16384;
export const MAGIC = new TextEncoder().encode('PMTiles');
export const EDITABLE = ['centerLat', 'centerLon', 'centerZoom'] as const satisfies readonly (keyof Header)[];
const offsets = {
  specVersion: 7, rootDirectoryOffset: 8, rootDirectoryLength: 16, jsonMetadataOffset: 24, jsonMetadataLength: 32,
  leafDirectoryOffset: 40, leafDirectoryLength: 48, tileDataOffset: 56, tileDataLength: 64,
  numAddressedTiles: 72, numTileEntries: 80, numTileContents: 88, clustered: 96, internalCompression: 97,
  tileCompression: 98, tileType: 99, minZoom: 100, maxZoom: 101, minLon: 102, minLat: 106,
  maxLon: 110, maxLat: 114, centerZoom: 118, centerLon: 119, centerLat: 123,
} as const satisfies Record<Exclude<keyof Header, 'etag'>, number>;

export function readHeader(input: ArrayBuffer): Header {
  const bytes = new Uint8Array(input);

  if (bytes.length < HEADER_SIZE || !MAGIC.every((byte, i) => bytes[i] === byte)) throw new Error('Invalid PMTiles header.');
  const header = bytesToHeader(input);

  if (header.specVersion !== 3) throw new Error('Editing requires a PMTiles v3 archive.');
  return header;
}

function isField(key: string): key is keyof typeof offsets {
  return Object.prototype.hasOwnProperty.call(offsets, key);
}

export function writeHeader(view: DataView, fields: Partial<Omit<Header, 'etag'>>): void {
  for (const key of Object.keys(fields)) {
    if (!isField(key)) continue;
    const value = fields[key];

    if (value === undefined) continue;
    const offset = offsets[key];

    if (offset >= offsets.rootDirectoryOffset && offset < offsets.clustered) view.setBigUint64(offset, BigInt(value), true);
    else if (key.endsWith('Lat') || key.endsWith('Lon')) view.setInt32(offset, Math.round(Number(value) * 1e7), true);
    else view.setUint8(offset, Number(value));
  }
}
