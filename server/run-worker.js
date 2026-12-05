import { Worker } from 'node:worker_threads';
export function runWorker(script, workerData) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(script, import.meta.url), {
      workerData,
      resourceLimits: { maxOldGenerationSizeMb: 512 }
    });
    const timer = setTimeout(() => {
      worker.terminate();
      reject(Object.assign(Error('文件解析超时'), { status: 400 }));
    }, 90000);
    worker.once('message', (result) => {
      clearTimeout(timer);
      result.error ? reject(Object.assign(Error(result.error), { status: 400 })) : resolve(result);
    });
    worker.once('error', (e) => {
      clearTimeout(timer);
      reject(e);
    });
    worker.once('exit', (code) => {
      clearTimeout(timer);
      if (code) reject(Object.assign(Error('文件解析进程退出'), { status: 400 }));
    });
  });
}
