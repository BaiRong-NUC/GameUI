const sha256 = require('./sha256.js');
const { localFileSystem, formats } = require('uxp').storage;
const { imaging, app } = require('photoshop');

// The key includes the original-size pixels, not a thumbnail, history ID or timestamp.
// Compound artwork still takes Photoshop's normal duplicate-and-composite path.
async function pixelKey(doc, bounds, layer, description) {
  const pixels = await imaging.getPixels({
    documentID: doc.id,
    ...(layer && { layerID: layer.id }),
    sourceBounds: bounds,
    colorSpace: 'RGB',
    colorProfile: 'sRGB IEC61966-2.1',
    componentSize: 8,
    applyAlpha: false
  });
  try {
    const data = pixels.imageData;
    if (pixels.level && pixels.level !== 0) return null;
    return sha256
      .create()
      .update(
        JSON.stringify([
          app.version,
          doc.resolution,
          bounds,
          pixels.sourceBounds,
          data.width,
          data.height,
          data.components,
          description
        ])
      )
      .update(await data.getData({ chunky: true }))
      .hex();
  } finally {
    await pixels.imageData.dispose();
  }
}

async function renderCache(documentId) {
  const root = await localFileSystem.getDataFolder();
  const name = 'render-v1-' + sha256(documentId);
  let folder;
  try {
    folder = await root.getEntry(name);
  } catch {
    folder = await root.createFolder(name);
  }
  const entries = new Map((await folder.getEntries()).map((entry) => [entry.name, entry]));
  const used = new Set();
  return {
    async render(doc, board, item, layer, description, render) {
      const left = board.left + (layer ? item.x : 0),
        top = board.top + (layer ? item.y : 0);
      let key;
      try {
        key = await pixelKey(
          doc,
          { left, top, right: left + item.width, bottom: top + item.height },
          layer,
          description
        );
      } catch {
        /* Fall back for unsupported imaging modes. */
      }
      if (!key) return render();
      const slot = `${layer ? 'layer-' + layer.id : 'board-' + item.id}.bin`;
      used.add(slot);
      const file = entries.get(slot);
      if (file) {
        try {
          const buffer = new Uint8Array(await file.read({ format: formats.binary }));
          const bytes = buffer.subarray(128);
          if (
            String.fromCharCode(...buffer.subarray(0, 64)) === key &&
            String.fromCharCode(...buffer.subarray(64, 128)) === sha256(bytes)
          )
            return bytes;
        } catch {
          /* An incomplete cache entry is regenerated. */
        }
      }
      const bytes = await render();
      try {
        const record = new Uint8Array(128 + bytes.length);
        record.set(Array.from(key + sha256(bytes), (c) => c.charCodeAt(0)));
        record.set(bytes, 128);
        const target = file ?? (await folder.createFile(slot, { overwrite: true }));
        await target.write(record.buffer, { format: formats.binary });
      } catch {
        /* Cache writes are optional, including when the disk is full. */
      }
      return bytes;
    },
    async finish() {
      for (const [slot, entry] of entries)
        if (/^(layer-\d+|board-(image|\d+))\.bin$/.test(slot) && !used.has(slot))
          await entry.delete().catch(() => {});
    }
  };
}
module.exports = { renderCache };
