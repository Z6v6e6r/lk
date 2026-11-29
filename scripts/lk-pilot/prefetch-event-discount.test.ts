import assert from "node:assert/strict";
import { test } from "node:test";
import { prefetchEventDiscount } from "../../src/lk-pilot/prefetchEventDiscount.ts";

const quoteResult = (expiresAt = Date.now() + 30_000) => ({
  data: { quotes: [{ expiresAt }] },
  error: null,
  status: 200,
});

test("the preview starts before tariffs resolve and is read without a second request", async () => {
  const tariffs = Promise.withResolvers<void>();
  const preview = Promise.withResolvers<ReturnType<typeof quoteResult>>();
  const calls: AbortSignal[] = [];
  const prefetch = new AbortController();
  const read = prefetchEventDiscount((signal) => {
    calls.push(signal);
    return preview.promise;
  }, prefetch.signal, () => true);
  const result = tariffs.promise.then(() => read(new AbortController().signal));

  assert.deepEqual(calls, [prefetch.signal]);
  const fresh = quoteResult();
  preview.resolve(fresh);
  tariffs.resolve();

  assert.equal(await result, fresh);
  assert.deepEqual(calls, [prefetch.signal]);
});

test("an expired early quote is replaced by a fresh request", async () => {
  const prefetch = new AbortController();
  const consumer = new AbortController();
  const calls: AbortSignal[] = [];
  const fresh = quoteResult();
  const read = prefetchEventDiscount(async (signal) => {
    calls.push(signal);
    return signal === prefetch.signal ? quoteResult(Date.now() - 1) : fresh;
  }, prefetch.signal, () => true);

  assert.equal(await read(consumer.signal), fresh);
  assert.deepEqual(calls, [prefetch.signal, consumer.signal]);
});

test("a changed session cannot reuse an early result", async () => {
  const prefetch = new AbortController();
  const consumer = new AbortController();
  const fresh = quoteResult();
  const read = prefetchEventDiscount(async (signal) =>
    signal === prefetch.signal ? quoteResult() : fresh, prefetch.signal, () => false);

  assert.equal(await read(consumer.signal), fresh);
});

test("leaving an event cannot trigger a fallback request", async () => {
  const prefetch = new AbortController();
  const consumer = new AbortController();
  const calls: AbortSignal[] = [];
  const read = prefetchEventDiscount(async (signal) => {
    calls.push(signal);
    throw new Error("aborted");
  }, prefetch.signal, () => true);
  prefetch.abort();
  consumer.abort();

  assert.equal(await read(consumer.signal), null);
  assert.deepEqual(calls, [prefetch.signal]);
});

test("a server refusal reaches the existing checkout validation", async () => {
  const refusal = { data: null, error: { status: 503, message: "Unavailable" }, status: 503 };
  let calls = 0;
  const read = prefetchEventDiscount<{ expiresAt: number }>(async () => {
    calls += 1;
    return refusal;
  }, new AbortController().signal, () => true);

  assert.equal(await read(new AbortController().signal), refusal);
  assert.equal(calls, 1);
});
