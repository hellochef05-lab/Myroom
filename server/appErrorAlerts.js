import { APP_ERROR_BATCH, appErrorCodes, isAppErrorCode } from "../shared/appErrors.js";

export const appErrorRetentionMs = 7 * 24 * 60 * 60 * 1000;

export function readAppErrorBatch(body) {
  if (!body || Object.keys(body).length !== 1 || !Array.isArray(body.codes)) return null;
  const { codes } = body;
  return codes.length && codes.length <= APP_ERROR_BATCH && codes.every(isAppErrorCode) ? codes : null;
}

export function aggregateAppErrors(previous, codes = [], now = Date.now()) {
  const recent = new Map(previous.filter(entry => isAppErrorCode(entry.code) &&
    Number.isFinite(entry.lastSeenAt) && now - entry.lastSeenAt < appErrorRetentionMs)
    .map(({ code, count, firstSeenAt, lastSeenAt }) => [code, { code, label: appErrorCodes[code], count, firstSeenAt, lastSeenAt }]));
  for (const code of codes) {
    if (!isAppErrorCode(code)) continue;
    const entry = recent.get(code);
    recent.set(code, {
      code, label: appErrorCodes[code], count: Math.min((entry?.count || 0) + 1, 1_000_000_000),
      firstSeenAt: entry?.firstSeenAt ?? now, lastSeenAt: now,
    });
  }
  return [...recent.values()].sort((a, b) => b.lastSeenAt - a.lastSeenAt);
}

export function createErrorBudget(ceiling = 1600) {
  let minute = -1;
  let used = 0;
  return (size, now = Date.now()) => {
    const current = Math.floor(now / 60_000);
    if (minute !== current) { minute = current; used = 0; }
    if (used + size > ceiling) return false;
    used += size;
    return true;
  };
}

export function mountAppErrorAlerts(app, { allowedOrigins, isReady, readDB, save, hasAdminPin, checkAdminPin }) {
  const allowed = new Set(allowedOrigins);
  const accept = createErrorBudget();
  let saveTimer;

  app.post("/api/app-errors", (req, res) => {
    if (!allowed.has(req.get("Origin"))) return res.sendStatus(403);
    const codes = readAppErrorBatch(req.body);
    if (!codes) return res.sendStatus(400);
    if (!isReady()) return res.sendStatus(503);
    if (!accept(codes.length)) return res.sendStatus(429);
    const db = readDB();
    db.appErrors = aggregateAppErrors(db.appErrors, codes);

    if (!saveTimer) {
      saveTimer = setTimeout(() => {
        saveTimer = undefined;
        void save(readDB());
      }, 5000);
      saveTimer.unref?.();
    }
    return res.sendStatus(204);
  });

  app.get("/api/admin/app-errors", (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!hasAdminPin()) return res.status(403).json({ error: "Set a custom Admin PIN to view app errors." });
    if (!checkAdminPin(req, res)) return;
    return res.json({ errors: aggregateAppErrors(readDB().appErrors) });
  });
}
