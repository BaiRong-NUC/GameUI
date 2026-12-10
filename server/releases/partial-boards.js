import { createReadStream } from 'node:fs';
import { Unzip, UnzipInflate } from 'fflate';
import { isPluginSliceMarked, pluginSliceMode } from '../imports/layers.js';

// Older selected-layer releases kept the original canvas dimensions only in the ZIP.
// Read just its manifest. PNG entries pass through without decompression.
const recent = new Map();
async function archiveFrames(file) {
  if (recent.has(file)) return recent.get(file);
  let frames;
  const zip = new Unzip((entry) => {
    if (!/(^|\/)manifest\.json$/.test(entry.name)) return;
    const chunks = [];
    entry.ondata = (error, bytes, final) => {
      if (error) throw error;
      chunks.push(bytes);
      if (!final) return;
      const manifest = JSON.parse(
        Buffer.concat(chunks)
          .toString('utf8')
          .replace(/^\uFEFF/, '')
      );
      frames = new Map(
        manifest.artboards.map((b) => [
          b.id,
          {
            width: b.width,
            height: b.height,
            slices: new Map(
              b.slices.map((slice, i) => [
                String(slice.layerId),
                {
                  order: slice.zOrder ?? i,
                  marked: isPluginSliceMarked(slice),
                  mode: pluginSliceMode(slice)
                }
              ])
            )
          }
        ])
      );
    };
    entry.start();
  });
  zip.register(UnzipInflate);
  for await (const chunk of createReadStream(file)) {
    zip.push(chunk);
    if (frames) break;
  }
  if (!frames) return new Map();
  if (recent.size >= 8) recent.delete(recent.keys().next().value);
  recent.set(file, frames);
  return frames;
}

export async function fillLegacyBoardFrames(s, items) {
  const boards = new Set(items.filter((i) => i.kind === 'board').map((i) => i.key));
  let pending = items.filter(
    (i) =>
      i.kind === 'slice' &&
      (i.marked === undefined || (i.marked && !i.mode) || (!boards.has(i.board) && !i.boardWidth))
  );
  const archive = items.find((i) => i.kind === 'archive' && i.documentId);
  if (!pending.length || !archive) return;
  for (const { hash } of s.all(
    'SELECT hash FROM versions WHERE asset=? AND number<=? ORDER BY number DESC',
    archive.id,
    archive.number
  )) {
    const frames = await archiveFrames(s.blob(hash));
    pending = pending.filter((slice) => {
      const frame = frames.get(slice.board);
      if (!frame) return true;
      const archived = frame.slices.get(slice.key);
      if (!boards.has(slice.board)) {
        slice.boardWidth ??= frame.width;
        slice.boardHeight ??= frame.height;
        slice.stackOrder = archived?.order;
      }
      if (!archived) return true;
      slice.marked ??= archived.marked;
      if (slice.marked) slice.mode ??= archived.mode;
      return false;
    });
    if (!pending.length) break;
  }
}
