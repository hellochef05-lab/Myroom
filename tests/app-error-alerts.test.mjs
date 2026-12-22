import test from "node:test";
import assert from "node:assert/strict";
import { appErrorCodes } from "../shared/appErrors.js";
import { readAppErrorBatch, aggregateAppErrors, appErrorRetentionMs, createErrorBudget } from "../server/appErrorAlerts.js";
import { createAppErrorReporter } from "../src/appErrorReporter.js";

test("only catalogued codes are ingested and raw error details never enter the records", () => {
  assert.equal(readAppErrorBatch({ codes: ["callCameraSwitch"], message: "private content" }), null);
  assert.equal(readAppErrorBatch({ codes: ["constructor"] }), null);
  assert.equal(readAppErrorBatch({ codes: ["arbitrary private value"] }), null);
  assert.equal(readAppErrorBatch({ codes: Array(26).fill("callCameraSwitch") }), null);
  const codes = readAppErrorBatch({ codes: ["callCameraSwitch", "loginFields"] });
  assert.deepEqual(codes, ["callCameraSwitch", "loginFields"]);
  assert.equal(aggregateAppErrors([], codes, 1000)[0].label, appErrorCodes.callCameraSwitch);
});

test("group counts include repeat errors and stale entries expire", () => {
  const old = aggregateAppErrors([], ["loginFields"], 10);
  const latest = aggregateAppErrors(old, ["callCameraSwitch", "callCameraSwitch"], 10 + appErrorRetentionMs);
  assert.deepEqual(latest, [{code:"callCameraSwitch", label:appErrorCodes.callCameraSwitch,
    count:2,firstSeenAt:10+appErrorRetentionMs,lastSeenAt:10+appErrorRetentionMs}]);
});

test("server budget rejects excess reports and recovers at the next minute", () => {
  const accept = createErrorBudget(3);
  assert.equal(accept(2, 10), true);
  assert.equal(accept(2, 20), false);
  assert.equal(accept(1, 30), true);
  assert.equal(accept(1, 60_010), true);
});

test("an offline validation error is saved and retried without raw content", async () => {
  let stored, online = false;
  const sent = [];
  const reporter = createAppErrorReporter({
    read: () => stored, save: value => {stored = JSON.parse(JSON.stringify(value));},
    online: () => online, post: async body => {sent.push(body);return {ok:true};},
  });
  reporter.report("loginFields");
  reporter.report("secret user input");
  await reporter.flush();
  assert.deepEqual(stored, ["loginFields"]);
  assert.deepEqual(sent, []);
  online = true;
  await reporter.flush();
  assert.deepEqual(sent, [{codes:["loginFields"]}]);
  assert.deepEqual(stored, []);
});

test("a displayed validation event reaches the admin feed; non-admin reads are denied", async () => {
  const { mountAppErrorAlerts } = await import("../server/appErrorAlerts.js");
  const handlers = new Map();
  const db = {appErrors: []};
  const app = {post: (path, fn) => handlers.set("POST " + path, fn), get: (path, fn) => handlers.set("GET " + path, fn)};
  mountAppErrorAlerts(app, {
    allowedOrigins:["https://sayup.test"], isReady: () => true, readDB: () => db, save() {},
    hasAdminPin: () => true, checkAdminPin(req, res) { if (req.admin) return true; res.sendStatus(403); return false; },
  });
  function invoke(route, request = {}) {
    const result = { status:200, headers:{} };
    const response = {
      status(code) { result.status=code; return this; },
      sendStatus(code) { result.status=code; return this; },
      set(key, value) { result.headers[key]=value; return this; },
      json(data) { result.data=data; return this; },
    };
    handlers.get(route)({get: () => request.origin, ...request}, response);
    return result;
  }
  const reporter = createAppErrorReporter({
    read: () => [], save() {}, online: () => true,
    post: async body => {
      const {status} = invoke("POST /api/app-errors",{origin:"https://sayup.test",body});
      return { status, ok:status===204 };
    },
  });
  reporter.report("loginFields");
  assert.equal(invoke("GET /api/admin/app-errors").status, 403);
  const admin = invoke("GET /api/admin/app-errors",{admin:true});
  assert.equal(admin.headers["Cache-Control"],"no-store");
  assert.equal(admin.data.errors[0].code,"loginFields");
  assert.equal(admin.data.errors[0].count,1);
  assert.equal(invoke("POST /api/app-errors",{origin:"https://other.test",body:{codes:["loginFields"]}}).status,403);
});
