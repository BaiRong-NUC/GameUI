import { parentPort, workerData } from 'node:worker_threads';
import { readSource } from './source.js';

try {
  const { preview } = await readSource(workerData.source);
  parentPort.postMessage({ preview });
} catch (error) {
  parentPort.postMessage({ error: error.message });
}
