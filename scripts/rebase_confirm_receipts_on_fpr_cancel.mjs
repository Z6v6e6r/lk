#!/usr/bin/env node
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { isDeepStrictEqual } from "node:util";

const originalHash = "66c64e44ea3ee971168e519203349e86bd4890799737e3aaa0e9a8d272174005";
const receiptHash = "eb96a83acee292d43b629dbc048ee899106f53faae24f4797fd0c9ab4c793332";
const incumbentHash = "b0162bb7648d67dfc0d6be3b30edf3ced1b22cf2a98cb1c4fcbbe41cfea5558e";
const sha = bytes => createHash("sha256").update(bytes).digest("hex");
const routes = [
  ["715662c56fc5eac6", "e656cff36a8cd210", "/lk/games/payment/confirm"],
  ["4d960c11d162d102", "e656cff36a8cd210", "/lk/games/confirm"],
  ["f6c011b9337a4513", "f6c011b9337a4516", "/lk/games/composite/payment/confirm"],
  ["f6c011b9337a4512", "f6c011b9337a4516", "/lk/games/composite/confirm"],
  ["1013697e1eed37b4", "54a133f45edb7183", "/pade-prime/lk/games/payment/confirm"],
  ["ec41a70fc004b0ea", "54a133f45edb7183", "/pade-prime/lk/games/confirm"],
  ["19a95a6f1a1ad071", "a8cfae5d52247b7b", "/pade-prime/lk/games/composite/payment/confirm"],
  ["396a0e98a19a50b3", "a8cfae5d52247b7b", "/pade-prime/lk/games/composite/confirm"],
];
const modifiedIds = [...new Set(routes.map(route => route[1])), "b44ef1de6874bc3e", "f6c011b9337a4514"].sort();

function readGraph(bytes, expectedHash) {
  assert.equal(sha(bytes), expectedHash, "Unrecognized raw flow preimage");
  const nodes = JSON.parse(bytes.toString("utf8"));
  assert.ok(Array.isArray(nodes));
  const map = new Map(nodes.map(node => [node.id, node]));
  assert.equal(map.size, nodes.length, "Duplicate graph ID");
  return map;
}

function requiredBoundary(original, reviewed) {
  const ids = new Set(modifiedIds);
  for (const [routeId, handlerId, url] of routes) {
    const route = original.get(routeId);
    assert.equal(route.type, "http in");
    assert.equal(route.method, "post");
    assert.equal(route.url, url);
    ids.add(routeId);
    const visited = new Set([routeId]);
    const queue = [[routeId, [routeId]]];
    let chain;
    while (queue.length) {
      const [id, current] = queue.shift();
      if (id === handlerId) {
        chain = current;
        break;
      }
      const node = original.get(id);
      for (const next of (node?.wires ?? []).flat()) {
        if (visited.has(next)) continue;
        visited.add(next);
        queue.push([next, [...current, next]]);
      }
    }
    assert.ok(chain, "Confirm route no longer leads to its trusted handler");
    for (const id of chain) ids.add(id);
  }

  for (const id of modifiedIds) {
    for (const target of original.get(id).wires.flat()) ids.add(target);
    for (const target of reviewed.get(id).wires.flat()) {
      if (original.has(target)) ids.add(target);
    }
  }
  for (const node of reviewed.values()) {
    if (original.has(node.id)) continue;
    if (node.z && original.has(node.z)) ids.add(node.z);
    if (node.clientNode && original.has(node.clientNode)) ids.add(node.clientNode);
    for (const target of (node.wires ?? []).flat()) if (original.has(target)) ids.add(target);
  }
  return ids;
}

/** Carry only the reviewed server graph delta. Whole-flow, route and touched-node checks stay pinned. */
export function rebaseConfirmReceipts(originalBytes, reviewedBytes, incumbentBytes) {
  const original = readGraph(originalBytes, originalHash);
  const reviewed = readGraph(reviewedBytes, receiptHash);
  const incumbent = readGraph(incumbentBytes, incumbentHash);
  const changed = [...original.keys()].filter(id => !isDeepStrictEqual(original.get(id), reviewed.get(id))).sort();
  assert.deepEqual(changed, modifiedIds);
  const added = [...reviewed.values()].filter(node => !original.has(node.id));
  assert.equal(added.length, 28);
  assert.ok(added.every(node => node.id.startsWith("ecp60_confirm_receipt_") && !incumbent.has(node.id)));

  const boundary = requiredBoundary(original, reviewed);
  for (const id of boundary) {
    assert.deepEqual(incumbent.get(id), original.get(id), "Confirmation boundary changed: " + id);
  }
  const combined = [...incumbent.values()].map(node => modifiedIds.includes(node.id) ? reviewed.get(node.id) : node);
  const bytes = Buffer.from(JSON.stringify([...combined, ...added], null, 2) + "\n");
  const inverse = Buffer.from(incumbentBytes);
  return { bytes, inverse, report: {
    scope: "offline-only",
    previousReceiptPreimageSha256: originalHash, previousReceiptCandidateSha256: receiptHash,
    beforeSha256: incumbentHash, candidateSha256: sha(bytes), inverseSha256: sha(inverse),
    beforeNodes: incumbent.size, afterNodes: combined.length + added.length,
    modifiedIds, addedIds: added.map(node => node.id),
    boundaryIds: [...boundary].sort(), routes: routes.map(route => route[2]), writes: "NOT_RUN",
  } };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2).map(p => path.resolve(p));
  assert.ok(args.length === 6 && new Set(args).size === 6 && !args.slice(3).some(fs.existsSync),
    "Usage: ORIGINAL REVIEWED INCUMBENT NEW-FORWARD NEW-INVERSE NEW-REPORT");
  const [original, reviewed, incumbent, forward, inverse, report] = args;
  const result = rebaseConfirmReceipts(fs.readFileSync(original), fs.readFileSync(reviewed), fs.readFileSync(incumbent));
  fs.writeFileSync(forward, result.bytes, { flag: "wx", mode: 0o600 });
  fs.writeFileSync(inverse, result.inverse, { flag: "wx", mode: 0o600 });
  fs.writeFileSync(report, JSON.stringify(result.report, null, 2) + "\n", { flag: "wx", mode: 0o600 });
}
