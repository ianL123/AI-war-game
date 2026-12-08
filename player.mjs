import {seededRandom} from './random.mjs';
import {Worker, isMainThread, parentPort, workerData} from 'node:worker_threads';

// Separate module instances let the same strategy play both seats with private memory.
if (!isMainThread && workerData?.battlePlayer) {
  if (workerData.seed !== undefined) Math.random = seededRandom(workerData.seed);
  const {default: decide} = await import(workerData.script);
  if (typeof decide !== 'function') throw Error('脚本需要默认导出 decide(state) 函数');
  parentPort.on('message', async state => {
    const orders = await decide(state);
    if (!Array.isArray(orders)) throw Error('decide(state) 应返回指令数组，待命时返回 []');
    parentPort.postMessage(orders);
  });
}

export function startPlayer(script, seed, dimensions) {
  const worker = new Worker(new URL(import.meta.url), {workerData:{battlePlayer:true, script, seed, dimensions}});
  let failure, pending;
  function fail(error) {
    failure = error;
    pending?.reject(error);
  }
  worker.on('error', fail);
  worker.on('exit', code => fail(Error('策略进程已退出，退出码 ' + code)));
  worker.on('message', orders => pending?.resolve(orders));
  return {
    async decide(state) {
      if (failure) throw failure;
      const timeout = setTimeout(() => fail(Error('策略在 5 秒内没有返回指令')), 5000);
      try {
        return await new Promise((resolve, reject) => {
          pending = {resolve, reject};
          worker.postMessage(state);
        });
      } finally {
        clearTimeout(timeout);
        pending = null;
      }
    },
    close:() => worker.terminate()
  };
}
