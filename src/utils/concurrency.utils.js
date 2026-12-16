/**
 * Bounded concurrency worker pool (faster than sequential loops, safer than unbounded Promise.all).
 * Isolates per-item errors so one failed task never aborts the rest of the batch.
 */

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Execute an async worker over `items` with at most `concurrency` tasks running in parallel.
 * @template T, R
 * @param {T[]} items
 * @param {number} concurrency
 * @param {(item: T, index: number) => Promise<R>} workerFn
 * @param {Object} [options]
 * @param {number} [options.delayBetweenMs=0] Optional pacing delay per worker between items
 * @returns {Promise<Array<{ status: 'fulfilled', value: R } | { status: 'rejected', reason: any }>>}
 */
export async function runWithConcurrency(items, concurrency, workerFn, options = {}) {
  if (!Array.isArray(items) || items.length === 0) return [];

  const limit = Math.max(1, Math.min(Number(concurrency) || 1, items.length));
  const delayBetweenMs = Math.max(0, Number(options.delayBetweenMs) || 0);
  const results = new Array(items.length);
  let nextIndex = 0;

  async function runWorker() {
    while (true) {
      const current = nextIndex++;
      if (current >= items.length) break;

      try {
        const value = await workerFn(items[current], current);
        results[current] = { status: 'fulfilled', value };
      } catch (reason) {
        results[current] = { status: 'rejected', reason };
      }

      if (delayBetweenMs > 0 && nextIndex < items.length) {
        await sleep(delayBetweenMs);
      }
    }
  }

  const workers = Array.from({ length: limit }, () => runWorker());
  await Promise.all(workers);
  return results;
}

export default {
  runWithConcurrency,
};
