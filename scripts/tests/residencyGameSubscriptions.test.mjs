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

function fixture(fetchSubscriptions, fetchProduct = async () => ({ data: { productId } })) {
  const module = { exports: {} };
  vm.runInNewContext(bundle.outputFiles[0].text, { fetchSubscriptions, fetchProduct, module });
  return module.exports.discoverResidencyGameSubscriptions;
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

test("a NEW Residency does not become a JOIN checkout option", async () => {
  const row = { ...paid, status: "NEW" };
  const discover = fixture(async () => ({ data: { last: true, content: [row] } }),
    async () => assert.fail("NEW right reached product lookup"));
  const choices = await discover(cached, [...ordinary, row], () => true, { activeOnly: true });
  assert.deepEqual(Array.from(choices, choice => choice.subscriptionId), ["ordinary"]);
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
