import { Zip, ZipPassThrough } from 'fflate';
import fs from 'node:fs';
import path from 'node:path';
import { reject } from '../infra/storage.js';

export function boardFrom(row, id) {
  const board = row.items.find((i) => i.kind === 'board' && i.id === Number(id));
  if (!board) reject(404, '此交付中没有该画板');
  return board;
}
export function installPacks(app, s, c) {
  s.run(
    'CREATE TABLE IF NOT EXISTS board_packs(id INTEGER PRIMARY KEY, fingerprint TEXT NOT NULL, files TEXT NOT NULL)'
  );
  const route = '/api/releases/:rid/boards/:bid/packs';
  function pack(req) {
    const row = c.release(req, req.params.rid, 'slice'),
      board = boardFrom(row, req.params.bid);
    if (!board.packs?.some((p) => p.id === Number(req.params.pack)))
      reject(404, '指定画板版本没有此切图包');
    return JSON.parse(s.one('SELECT files FROM board_packs WHERE id=?', req.params.pack).files);
  }
  app.get(route + '/:pack', (req, res) =>
    res.json(pack(req).map(({ hash, ...info }, id) => ({ ...info, id })))
  );
  app.get(route + '/:pack/files/:index', (req, res) => {
    const files = pack(req);
    const file = /^\d+$/.test(req.params.index) && files[Number(req.params.index)];
    if (!file) reject(404, '切图包中没有该文件');
    res.download(s.blob(file.hash), path.posix.basename(file.name), { dotfiles: 'allow' });
  });
  app.get(route + '/:pack/download', async (req, res) => {
    const files = pack(req);
    const ids =
      req.query.ids === undefined
        ? files.map((_, i) => i)
        : String(req.query.ids)
            .split(',')
            .map((v) => (/^\d+$/.test(v) ? Number(v) : -1));
    if (!ids.length || ids.length > 500 || ids.some((id) => !files[id]))
      reject(400, '切图选择无效');
    res.attachment(`board-${req.params.bid}-pack-${req.params.pack}.zip`);
    const zip = new Zip((error, data, last) => {
      if (error) return res.destroy(error);
      res.write(data);
      if (last) res.end();
    });
    for (const id of new Set(ids)) {
      const file = files[id],
        entry = new ZipPassThrough(file.name);
      zip.add(entry);
      for await (const chunk of fs.createReadStream(s.blob(file.hash))) {
        if (res.destroyed) return;
        entry.push(chunk);
      }
      entry.push(new Uint8Array(), true);
    }
    zip.end();
  });
}
