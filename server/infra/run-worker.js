import { Worker } from 'node:worker_threads';
export function runWorker(script, workerData, progress) {
  return new Promise((resolve, reject) => {
    // Structured cloning a typed-array view can truncate its length above 4 GiB.
    // Send the backing store and its numeric range separately for staged uploads.
    for (const key of ['source', 'archive']) {
      const source = workerData[key];
      if (!(source?.buffer instanceof SharedArrayBuffer)) continue;
      workerData = {
        ...workerData,
        [key]: {
          buffer: source.buffer,
          byteOffset: source.byteOffset,
          byteLength: source.byteLength
        }
      };
    }
    const worker = new Worker(script, { workerData });
    worker.on('message', (result) => {
      if (result.progress !== undefined) return progress?.(result.progress);
      result.error
        ? reject(Object.assign(Error(result.error), { status: result.status || 400 }))
        : resolve(result);
    });
    worker.once('error', (e) => {
      reject(e);
    });
    worker.once('exit', (code) => {
      if (code) reject(Object.assign(Error('文件解析进程退出'), { status: 400 }));
    });
  });
}
