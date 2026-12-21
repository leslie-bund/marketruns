import assert from "node:assert/strict";
import test from "node:test";
import { createPollingController } from "../src/api/polling.ts";
import { partitionRunnerTrips } from "../src/features/logistics/runner-trips.ts";

const settle = async () => {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
};

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function pollingHarness({ foreground = true, load }) {
  let currentForeground = foreground;
  let listener = null;
  let nextTimer = 0;
  const timers = new Map();
  const data = [];
  const errors = [];
  const controller = createPollingController({
    load,
    intervalMs: 10_000,
    isForeground: () => currentForeground,
    subscribeToForeground: (nextListener) => {
      listener = nextListener;
      return () => { listener = null; };
    },
    onData: (value) => data.push(value),
    onError: (error) => errors.push(error),
    setTimer: (callback, intervalMs) => {
      nextTimer += 1;
      timers.set(nextTimer, { callback, intervalMs });
      return nextTimer;
    },
    clearTimer: (timer) => timers.delete(timer),
  });

  return {
    controller,
    data,
    errors,
    timers,
    setForeground(value) {
      currentForeground = value;
      listener?.();
    },
    runNextTimer() {
      const next = timers.entries().next().value;
      assert.ok(next, "expected a scheduled poll");
      const [id, timer] = next;
      timers.delete(id);
      timer.callback();
      return timer.intervalMs;
    },
  };
}

test("all-leg Runner Trips partition locally without losing initial loading states", () => {
  const first = { offer: { tripId: "trip:first", route: { leg: "first-mile" } } };
  const second = { offer: { tripId: "trip:second", route: { leg: "second-mile" } } };
  const last = { offer: { tripId: "trip:last", route: { leg: "last-mile" } } };
  const otherLast = { offer: { tripId: "trip:last-two", route: { leg: "last-mile" } } };

  assert.deepEqual(partitionRunnerTrips(null), { firstMile: null, secondMile: null, lastMile: null });
  assert.deepEqual(partitionRunnerTrips([last, first, otherLast, second]), {
    firstMile: [first],
    secondMile: [second],
    lastMile: [last, otherLast],
  });
});

test("polling stops in the background and refreshes immediately on foreground resume", async () => {
  let loads = 0;
  const harness = pollingHarness({
    load: async () => {
      loads += 1;
      return loads;
    },
  });

  assert.equal(loads, 1);
  await settle();
  assert.deepEqual(harness.data, [1]);
  assert.equal(harness.timers.size, 1);

  harness.setForeground(false);
  assert.equal(harness.timers.size, 0);
  harness.controller.refresh();
  await settle();
  assert.equal(loads, 1);

  harness.setForeground(true);
  assert.equal(loads, 2);
  await settle();
  assert.deepEqual(harness.data, [1, 2]);
  assert.equal(harness.runNextTimer(), 10_000);
  assert.equal(loads, 3);
  harness.controller.dispose();
  assert.equal(harness.timers.size, 0);
});

test("a background mount and manual background refresh issue no request", async () => {
  let loads = 0;
  const harness = pollingHarness({
    foreground: false,
    load: async () => {
      loads += 1;
      return loads;
    },
  });

  harness.controller.refresh();
  await settle();
  assert.equal(loads, 0);
  harness.setForeground(true);
  assert.equal(loads, 1);
  harness.controller.dispose();
});

test("manual and reconnect refresh replace the scheduled poll", async () => {
  let loads = 0;
  const harness = pollingHarness({
    load: async () => {
      loads += 1;
      return loads;
    },
  });
  await settle();
  assert.equal(harness.timers.size, 1);

  harness.controller.refresh();
  assert.equal(loads, 2);
  assert.equal(harness.timers.size, 0);
  await settle();
  assert.equal(harness.timers.size, 1);

  harness.controller.refresh();
  assert.equal(loads, 3);
  await settle();
  assert.deepEqual(harness.data, [1, 2, 3]);
  harness.controller.dispose();
});

test("a completed mutation queues a fresh read behind an older in-flight poll", async () => {
  const requests = [];
  const harness = pollingHarness({
    load: () => {
      const request = deferred();
      requests.push(request);
      return request.promise;
    },
  });
  assert.equal(requests.length, 1);

  harness.controller.refresh();
  assert.equal(requests.length, 1);
  requests[0].resolve({ version: "before-mutation" });
  await settle();
  assert.equal(requests.length, 2);

  requests[1].resolve({ version: "after-mutation" });
  await settle();
  assert.deepEqual(harness.data, [{ version: "before-mutation" }, { version: "after-mutation" }]);
  assert.equal(harness.timers.size, 1);
  harness.controller.dispose();
});

test("an in-flight read cannot schedule another poll after backgrounding or disposal", async () => {
  const request = deferred();
  let loads = 0;
  const harness = pollingHarness({
    load: () => {
      loads += 1;
      return request.promise;
    },
  });

  harness.setForeground(false);
  request.resolve("stale");
  await settle();
  assert.deepEqual(harness.data, ["stale"]);
  assert.equal(harness.timers.size, 0);
  assert.equal(loads, 1);

  harness.setForeground(true);
  assert.equal(loads, 2);
  harness.controller.dispose();
  request.resolve("ignored");
  await settle();
  assert.equal(harness.timers.size, 0);
});
