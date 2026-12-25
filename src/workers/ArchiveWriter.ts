import { mercator, type AreaBounds } from './PmtilesMessages';
import { DIRECTORY_LIMIT, HEADER_SIZE, MAGIC, writeHeader } from './PmtilesHeader';
import { gzipSync } from 'fflate';
import { PbfWriter } from 'pbf';
import { Compression, TileType } from 'pmtiles';

interface Entry {
  id: number;
  length: number;
}

export function compress(bytes: Uint8Array): Uint8Array {
  return gzipSync(bytes, { level: 3, mtime: 0 });
}

function directory(entries: Entry[], { leaves = false, firstOffset = 0 } = {}): Uint8Array {
  const writer = new PbfWriter();
  let previous = 0;

  writer.writeVarint(entries.length);
  for (const entry of entries) {
    writer.writeVarint(entry.id - previous);
    previous = entry.id;
  }
  for (let i = 0; i < entries.length; i++) writer.writeVarint(leaves ? 0 : 1);
  for (const entry of entries) writer.writeVarint(entry.length);
  for (let i = 0; i < entries.length; i++) writer.writeVarint(i ? 0 : firstOffset + 1);

  return compress(writer.finish());
}

export function assembleArchive(entries: Entry[], tiles: Uint8Array[], metadata: Uint8Array, [west, south, east, north]: AreaBounds,
  minZoom: number, maxZoom: number, zoom: number): ArrayBuffer {
  const tileBytes = tiles.reduce((sum, tile) => sum + tile.length, 0);
  const leaves: Uint8Array[] = [];
  let root = directory(entries);

  if (root.length + HEADER_SIZE > DIRECTORY_LIMIT) {
    const pointers: Entry[] = [];
    let dataOffset = 0;

    for (let i = 0; i < entries.length; i += 4096) {
      const batch = entries.slice(i, i + 4096);
      const leaf = directory(batch, { firstOffset: dataOffset });

      for (const entry of batch) dataOffset += entry.length;

      leaves.push(leaf);
      pointers.push({ id: entries[i].id, length: leaf.length });
    }
    root = directory(pointers, { leaves: true });
    if (root.length + HEADER_SIZE > DIRECTORY_LIMIT) throw new Error('Archive directory exceeds 16 KiB.');
  }
  const leafBytes = leaves.reduce((sum, leaf) => sum + leaf.length, 0);
  const metadataOffset = HEADER_SIZE + root.length;
  const leafOffset = metadataOffset + metadata.length;
  const tileOffset = leafOffset + leafBytes;
  const buffer = new ArrayBuffer(tileOffset + tileBytes);
  const header = new DataView(buffer);
  const bytes = new Uint8Array(buffer);

  bytes.set(MAGIC);
  const padding = (low: number, high: number) => Math.round(low * 1e7) === Math.round(high * 1e7) ? 1e-7 : 0;
  const dx = padding(west, east), dy = padding(south, north);
  const span = Math.max((east - west) / 360, mercator(north) - mercator(south));
  const fit = Math.floor(Math.log2(0.8 / span));

  writeHeader(header, {
    specVersion: 3, rootDirectoryOffset: HEADER_SIZE, rootDirectoryLength: root.length,
    jsonMetadataOffset: metadataOffset, jsonMetadataLength: metadata.length,
    leafDirectoryOffset: leafOffset, leafDirectoryLength: leafBytes, tileDataOffset: tileOffset, tileDataLength: tileBytes,
    numAddressedTiles: entries.length, numTileEntries: entries.length, numTileContents: tiles.length,
    clustered: true, internalCompression: Compression.Gzip, tileCompression: Compression.Gzip, tileType: TileType.Mvt,
    minZoom, maxZoom, minLon: Math.max(-180, west - dx), maxLon: Math.min(180, east + dx),
    minLat: Math.max(-85.05112878, south - dy), maxLat: Math.min(85.05112878, north + dy),
    centerZoom: Math.max(minZoom, Math.min(maxZoom, Math.round(zoom), fit)),
    centerLon: (west + east) / 2,
    centerLat: Math.atan(Math.sinh((mercator(north) + mercator(south)) * Math.PI)) * 180 / Math.PI,
  });
  let offset = HEADER_SIZE;

  for (const chunk of [root, metadata, ...leaves, ...tiles]) {
    bytes.set(chunk, offset);
    offset += chunk.length;
  }

  return buffer;
}
