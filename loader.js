// Downloads, checks and starts the body-tracking files. No DOM, so it can be tested.
const CDN = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.5.0';

// Fixed versions. A file whose fingerprint differs is refused. Sizes are unpacked bytes.
export const FILES = [
  { name: 'bundle', url: `${CDN}/vision_bundle.mjs`, bytes: 168229, sha256: '841243fae6e875aabc14ee1578edb8ca3eb718aaa2914685dedb9ad198a5e43e' },
  { name: 'glue', url: `${CDN}/wasm/vision_wasm_internal.js`, bytes: 345233, sha256: '67b4ad679449712b3711f2979a580f893980e05e6ccec74c89149094387ed8b4' },
  { name: 'wasm', url: `${CDN}/wasm/vision_wasm_internal.wasm`, bytes: 13793926, sha256: '19a52123f13011bc106556d5c40f5deda922e01220ebb9acca9b2c7292bd0122' },
  { name: 'model', url: 'https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task', bytes: 5777746, sha256: '59929e1d1ee95287735ddd833b19cf4ac46d29bc7afddbbf6753c459690d574a' },
];

async function sha256(bytes) {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// A verified copy of one file, from the browser's cache or the network.
export async function fetchFile(file, { fetchFn, cache, stallMs, onBytes }) {
  const hit = await cache?.match(file.url).catch(() => null);
  if (hit) {
    const bytes = new Uint8Array(await hit.arrayBuffer());
    if ((await sha256(bytes)) === file.sha256) {
      onBytes(bytes.length);
      return bytes;
    }
    await cache.delete(file.url).catch(() => {});
  }

  // Give up when nothing arrives for a while, so a retry can be offered.
  const abort = new AbortController();
  let timer;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => abort.abort(), stallMs);
  };
  const parts = [];
  try {
    arm();
    const res = await fetchFn(file.url, { signal: abort.signal });
    if (!res.ok) throw new Error(`The download server answered ${res.status}.`);
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      arm();
      parts.push(value);
      onBytes(value.length);
    }
  } catch (e) {
    if (abort.signal.aborted) throw new Error('The download stalled.');
    if (e instanceof TypeError) throw new Error('Could not reach the download server.');
    throw e;
  } finally {
    clearTimeout(timer);
  }

  const bytes = new Uint8Array(await new Blob(parts).arrayBuffer());
  if ((await sha256(bytes)) !== file.sha256) throw new Error('A downloaded file did not match its expected contents.');
  await cache?.put(file.url, new Response(bytes)).catch(() => {});
  return bytes;
}

const withTimeout = (promise, ms, message) => new Promise((ok, fail) => {
  const timer = setTimeout(() => fail(new Error(message)), ms);
  promise.then(ok, fail).finally(() => clearTimeout(timer));
});

// start(files) must resolve to { engine, delegate }.
export function createTracking({
  start, onState, openCache, fetchFn = (...a) => fetch(...a), files = FILES,
  stallMs = 45000, startMs = 90000,
}) {
  let pending = null;
  let state = { phase: 'idle', percent: 0, error: null };
  const set = (change) => {
    state = { ...state, ...change };
    onState?.(state);
  };

  // Safe to call often: one attempt runs at a time, and a failed one can be tried again.
  function load() {
    pending ??= (async () => {
      const began = Date.now();
      set({ phase: 'downloading', percent: 0, error: null });
      const cache = (await openCache?.().catch(() => null)) ?? null;
      const total = files.reduce((n, f) => n + f.bytes, 0);
      let got = 0;
      const data = {};
      for (const file of files) {
        data[file.name] = await fetchFile(file, {
          fetchFn, cache, stallMs,
          onBytes: (n) => {
            got += n;
            const percent = Math.min(99, Math.floor((100 * got) / total));
            if (percent !== state.percent) set({ percent });
          },
        });
      }
      set({ phase: 'starting', percent: 99 });
      const { engine, delegate } = await withTimeout(start(data), startMs, 'Body tracking took too long to start.');
      set({ phase: 'ready', percent: 100, delegate, seconds: (Date.now() - began) / 1000 });
      return engine;
    })().catch((e) => {
      pending = null;
      set({ phase: 'failed', error: e.message || 'Body tracking could not start.' });
      throw e;
    });
    return pending;
  }

  return { load, get state() { return state; } };
}
