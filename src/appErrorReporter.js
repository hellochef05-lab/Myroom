import { APP_ERROR_BATCH, isAppErrorCode } from "../shared/appErrors.js";

export function createAppErrorReporter({ read, save, post, online, schedule = () => {} }) {
  const previous = read();
  let queue = Array.isArray(previous) ? previous.filter(isAppErrorCode).slice(-100) : [];
  let busy = false;
  let sending = [];
  const persist = () => save([...sending, ...queue].slice(-100));
  async function flush() {
    if (busy || !online() || !queue.length) return;
    busy = true;
    try {
      while (online() && queue.length) {
        const codes = sending = queue.splice(0, APP_ERROR_BATCH);
        let response;
        try { response = await post({ codes }); } catch { /* Retry on reconnect. */ }
        sending = [];
        if (!response?.ok && (!response || response.status === 408 || response.status === 429 || response.status >= 500)) {
          queue = [...codes, ...queue].slice(-100);
          persist();
          schedule(flush);
          return;
        }
        persist();
      }
    } finally { busy = false; }
  }
  return {
    flush,
    report(code) {
      if (!isAppErrorCode(code)) return;
      queue.push(code);
      if (queue.length > 100) queue.shift();
      persist();
      void flush();
    },
  };
}

const storageKey = "sayup_pending_error_codes";
let reporter;

function getReporter() {
  if (reporter) return reporter;
  let timer;
  const base = import.meta.env?.VITE_API_BASE_URL || "http://localhost:4000";
  reporter = createAppErrorReporter({
    read: () => {
      try { return JSON.parse(sessionStorage.getItem(storageKey) || "[]"); } catch { return []; }
    },
    save: codes => {
      try { if (codes.length) sessionStorage.setItem(storageKey, JSON.stringify(codes)); else sessionStorage.removeItem(storageKey); }
      catch { /* Keep the small queue in memory instead. */ }
    },
    online: () => navigator.onLine,
    post: body => fetch(`${base}/api/app-errors`, {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body), keepalive: true, signal: AbortSignal.timeout(10000),
    }),
    schedule: flush => {
      if (timer) return;
      timer = setTimeout(() => { timer = null; void flush(); }, 30000);
    },
  });
  return reporter;
}

export function reportAppError(code) { getReporter().report(code); }
export function showAppError(code, message) {
  reportAppError(code);
  window.alert(message);
}
export function startAppErrorReporting() {
  const instance = getReporter();
  window.addEventListener("online", instance.flush);
  void instance.flush();
}
