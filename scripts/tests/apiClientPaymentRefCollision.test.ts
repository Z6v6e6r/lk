import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

test("payment lookup envelopes preserve every distinct game for collision detection", () => {
  const source = fs.readFileSync("src/utils/apiClient.ts", "utf8");
  const start = source.indexOf("export async function apiFetchPadelGameByPaymentRef");
  const end = source.indexOf("export async function", start + 20);
  const lookup = source.slice(start, end);
  const extract = lookup.indexOf("const records = extractPadelGameRecordList(response.data)");
  const collision = lookup.indexOf("if (records.length > 1)");
  const singleFallback = lookup.indexOf("normalizePadelGameRecord(response.data)");
  assert.ok(extract >= 0);
  assert.ok(collision > extract);
  assert.ok(singleFallback > collision);
  assert.doesNotMatch(lookup, /const records = single \? \[single\]/);
});

test("schedule draft lookup preserves kopecks for the exact payment comparison", async () => {
  const { createServer } = await import("vite");
  const server = await createServer({
    configFile: false, logLevel: "silent", optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null },
  });
  try {
    const { extractPadelGameRecordList } = await server.ssrLoadModule("/src/utils/apiClient.ts");
    for (const [amount, expected] of [[1137.5, 1137.5], ["918,75", 918.75], [250, 250], [0, 0], ["invalid", null]]) {
      const [draft] = extractPadelGameRecordList({ games: [{
        id: "fixture", status: "PAYMENT_PENDING", metadata: { schedulePaymentVersion: 1 },
        payment: { amount, paid: false },
      }] });
      assert.equal(draft.payment.amount, expected);
    }
  } finally {
    await server.close();
  }
});
