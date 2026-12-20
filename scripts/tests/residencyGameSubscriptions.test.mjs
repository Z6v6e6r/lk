import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import { build } from "esbuild";

const bundle = await build({
  entryPoints: ["src/components/games/residencyGameSubscriptions.ts"],
  bundle: true, write: false, format: "cjs", platform: "node", logLevel: "silent",
  plugins: [{ name: "synthetic-residency-discovery", setup(builder) {
    builder.onResolve({ filter: /utils\/apiClient$/ }, () => ({ path: "api", namespace: "fixture" }));
    builder.onResolve({ filter: /utils\/authTokenStorage$/ }, () => ({ path: "auth", namespace: "fixture" }));
    builder.onLoad({ filter: /^api$/, namespace: "fixture" }, () => ({ contents: `
      export const apiFetchSubscriptions = (...args) => globalThis.fetchSubscriptions(...args);
      export const apiFetchSubscriptioName = (...args) => globalThis.fetchProduct(...args);
    ` }));
    builder.onLoad({ filter: /^auth$/, namespace: "fixture" }, () => ({ contents:
      "export const readAuthToken = () => 'synthetic-actor';",
    }));
  } }],
});

const productId = "4037a3a3-e551-4f9a-a9db-1410e46b8635";
const id = "93c5a63d-a14c-43ab-bd61-000000000001";
const paid = { subscriptionId: id, status: "ACTIVE", productId, cost: 79000 };
const ordinary = [{ subscriptionId: "ordinary", status: "ACTIVE" }];
const cached = { last: true, totalElements: 0, content: [] };

function client(fetchSubscriptions, fetchProduct = async () => ({ data: { productId } })) {
  const module = { exports: {} };
  vm.runInNewContext(bundle.outputFiles[0].text, { fetchSubscriptions, fetchProduct, module });
  return module.exports;
}

function fixture(...args) {
  return client(...args).discoverResidencyGameSubscriptions;
}

test("an active right is discovered after an older complete list cached no right", async () => {
  let requests = 0;
  const discover = fixture(async options => {
    assert.equal(options.fresh, true);
    assert.equal(options.size, 1000);
    requests += 1;
    return { data: { last: true, totalElements: 1, content: [paid] } };
  }, async (instance, _phone, options) => {
    assert.equal(instance, id);
    assert.equal(options.requireProductId, true);
    return { data: { productId } };
  });
  const [fromInvite, fromDetails] = await Promise.all([
    discover(cached, ordinary, () => true),
    discover(cached, ordinary, () => true),
  ]);
  for (const choices of [fromInvite, fromDetails]) {
    assert.equal(choices.length, 2);
    assert.equal(choices[0].subscriptionId, ordinary[0].subscriptionId);
    assert.equal(choices[1].subscriptionId, id);
    assert.equal(choices[1].residencyGameCandidate, true);
  }
  assert.equal(requests, 1);
});

test("NEW Residency is a quote candidate only after server product resolution", async () => {
  const row = { ...paid, status: "NEW", activationDate: null, expirationDate: null, visitsLeft: 0 };
  const load = async () => ({ data: { last: true, content: [row] } });
  for (const resolved of [productId, "another-product", undefined]) {
    const discover = fixture(load, async () => ({ data: { productId: resolved } }));
    const choices = await discover(cached, [...ordinary, row], () => true, { forJoin: true });
    assert.deepEqual(Array.from(choices, choice => choice.subscriptionId),
      resolved === productId ? ["ordinary", id] : ["ordinary"]);
    if (resolved === productId) assert.equal(choices[1].residencyGameCandidate, true);
  }
});

test("inconsistent, held and inactive subscriptions stay out of JOIN discovery", async () => {
  for (const change of [{ activationDate: "2026-01-01" }, { expirationDate: "2027-01-01" },
    { holdUntil: "2099-01-01" }, { status: "EXPIRED" }, { status: "CANCELLED" }]) {
    const row = { ...paid, status: "NEW", ...change };
    const discover = fixture(async () => ({ data: { content: [row] } }));
    assert.equal((await discover(cached, ordinary, () => true, { forJoin: true })).length, 1);
  }
});

test("optional discovery errors and malformed rows preserve ordinary options", async () => {
  for (const load of [async () => { throw new Error("unavailable"); }, async () => ({ data: { content: [null] } })]) {
    const discover = fixture(load, async () => assert.fail("unverified row reached metadata lookup"));
    const choices = await discover(cached, ordinary, () => true);
    assert.equal(choices.length, 1);
    assert.equal(choices[0].subscriptionId, ordinary[0].subscriptionId);
  }
});

test("the serving CREATE path still discovers its paid NEW Residency", async () => {
  const row = { ...paid, status: "NEW" };
  const discover = fixture(async () => ({ data: { last: true, content: [row] } }));
  const choices = await discover(cached, ordinary, () => true);
  assert.deepEqual(Array.from(choices, choice => choice.subscriptionId), ["ordinary", id]);
});

test("warm JOIN can render ordinary visits while a single fresh read discovers a new Residency", async () => {
  const fresh = Promise.withResolvers();
  let requests = 0;
  const api = client(options => {
    if (options.snapshotOnly) return { data: { content: ordinary } };
    requests++;
    return fresh.promise;
  });
  const result = await api.fetchJoinSubscriptions();
  assert.equal(result.data.content, ordinary);
  const discovery = api.discoverResidencyGameSubscriptions(result.data, ordinary, () => true, { forJoin: true }, result.latest);
  fresh.resolve({ data: { content: [paid] } });
  assert.equal((await discovery)[1].subscriptionId, id);
  assert.equal(requests, 1);
});

test("cold JOIN reuses the full list and never falls back through an authorization refusal", async () => {
  for (const status of [200, 401, 403, 503]) {
    const calls = [];
    const api = client(async options => {
      if (options?.snapshotOnly) return { data: null };
      calls.push(options?.size ?? "default");
      if (status !== 200 && options?.fresh) return { error: { status }, status, data: null };
      return { data: { content: [...ordinary, paid] } };
    });
    const result = await api.fetchJoinSubscriptions();
    if (status === 401 || status === 403) assert.equal(result.error.status, status);
    else {
      assert.equal(result.data.content.length, 2);
      const choices = await api.discoverResidencyGameSubscriptions(result.data, ordinary, () => true, { forJoin: true }, result.latest);
      assert.equal(choices[1].subscriptionId, id);
    }
    assert.deepEqual(calls, status === 503 ? [1000, "default"] : [1000]);
  }
});

test("a full page of visits keeps the first 20 priceable without exceeding the preview contract", async () => {
  const visits = Array.from({ length: 21 }, (_, index) => ({ subscriptionId: 'visit-' + index }));
  const api = client(() => assert.fail("unexpected fetch"));
  const result = await api.discoverResidencyGameSubscriptions({ content: visits }, visits, () => true, { forJoin: true }, null);
  assert.deepEqual(Array.from(result), visits.slice(0, 20));
});

test("only a fresh complete list without current plans can expose comparisons", async () => {
  for (const [data, expected] of [
    [cached, true], [{ ...cached, last: false }, false], [{ ...cached, totalElements: 2 }, false],
    [{ ...cached, number: 1 }, false], [{ ...cached, content: [paid], totalElements: 1 }, false],
    [{ ...cached, content: [{ ...paid, status: "NEW" }], totalElements: 1 }, false],
    [{ ...cached, content: [{ ...paid, status: "EXPIRED" }], totalElements: 1 }, true],
    [null, false],
  ]) {
    const api = client(async options => options?.fresh ? { data, status: data ? 200 : 503 }
      : { data: cached, status: 200 });
    let count = 0;
    const onNoPlans = () => { count++; };
    await api.discoverResidencyGameSubscriptions(cached, [], () => true, { onNoPlans });
    await api.fetchJoinSubscriptions(onNoPlans);
    assert.equal(count, expected ? 2 : 0);
  }
});
