const POLL_MS = 50;
const trackers = new WeakMap();

/** Counts the page's in-flight requests. Call before the action whose requests matter. */
export function trackRequests(page) {
  let tracker = trackers.get(page);
  if (tracker) return tracker;
  tracker = { inFlight: new Set(), changedAt: 0 };
  trackers.set(page, tracker);
  page.on('request', (request) => {
    tracker.inFlight.add(request);
    tracker.changedAt = Date.now();
  });
  const done = (request) => {
    tracker.inFlight.delete(request);
    tracker.changedAt = Date.now();
  };
  page.on('requestfinished', done);
  page.on('requestfailed', done);
  return tracker;
}

/** Runs in the page: ms since the last DOM mutation. A new document starts at 0. */
function sinceMutation() {
  if (!window.__walkthroughMutation) {
    const state = { at: performance.now() };
    new MutationObserver(() => { state.at = performance.now(); })
      .observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    window.__walkthroughMutation = state;
  }
  return performance.now() - window.__walkthroughMutation.at;
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });

/** Resolves with the elapsed ms once the network and DOM are quiet, or at timeoutMs. */
export async function waitForSettle(page, { quietMs = 300, timeoutMs = 5000 } = {}) {
  const tracker = trackRequests(page);
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    let timer;
    const idle = await Promise.race([
      // evaluate fails while the page is navigating: not quiet yet
      page.evaluate(sinceMutation).catch(() => 0),
      new Promise((resolve) => { timer = setTimeout(resolve, timeoutMs - (Date.now() - start), 0); }),
    ]);
    clearTimeout(timer);
    const now = Date.now();
    const quietFor = Math.min(idle, now - tracker.changedAt, now - start);
    if (tracker.inFlight.size === 0 && quietFor >= quietMs) break;
    await sleep(Math.min(POLL_MS, Math.max(0, timeoutMs - (now - start))));
  }
  return Date.now() - start;
}
