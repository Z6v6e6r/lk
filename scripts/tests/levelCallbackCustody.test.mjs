import { createHmac, randomBytes } from 'node:crypto';
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm, realpath } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

import { openCallbackCustody, openVivaCallbackCustody, vivaCallbackHandler } from "../lib/levelCallbackCustody.mjs";

const outageMs = Number(process.env.LEVEL_T05_OUTAGE_MS ?? 100);
test("durable ingress survives receiver outage, inbox restart and lost receiver ACK", { timeout: outageMs + 15000 }, async t => {
  const dir = await mkdtemp(join(await realpath(tmpdir()), "level-callback-custody-"));
  const file = join(dir, "inbox.db");
  const original = { issuer: "fixture-issuer", tenant: "fixture-tenant", actor: "fixture-actor",
    route: "padel-day:confirm", originalKey: "fixture-key", guardId: "fixture-guard", providerReceipt: "fixture-receipt" };
  const servers = new Set();
  const closeServer = async server => {
    if (server.listening) await new Promise(resolve => server.close(resolve));
  };
  t.after(async () => {
    for (const server of servers) await closeServer(server);
    await rm(dir, { recursive: true, force: true });
  });
  async function listen(port, handler) {
    const server = createServer(handler);
    servers.add(server);
    server.listen(port, "127.0.0.1");
    await once(server, "listening");
    return server;
  }
  const prior = await listen(0, (_req, reply) => reply.end());
  const port = prior.address().port;
  await closeServer(prior); // The only receiver is now genuinely unavailable.
  const started = Date.now();
  let writes = 0;
  let deliveries = 0;
  const receiverDbPath = join(dir, "receiver.db");
  let receiverDb = new DatabaseSync(receiverDbPath);
  receiverDb.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL; CREATE TABLE receipts (id TEXT PRIMARY KEY, receipt TEXT NOT NULL)");
  t.after(() => receiverDb.close());
  let oldAttempt;
  let absentProof = false;
  const verifier = async context => context.verified === true ? context.data : null;
  const receiver = {
    async readOriginal(input, intent) {
      assert.deepEqual(input, original);
      const accepted = receiverDb.prepare("SELECT receipt FROM receipts WHERE id = ?").get(intent.custodyId);
      if (accepted) return JSON.parse(accepted.receipt);
      if (!absentProof) return null;
      return { state: "ORIGINAL_NOT_ACCEPTED", custodyId: intent.custodyId, fingerprint: intent.fingerprint,
        priorEpoch: intent.epoch, attemptId: intent.attemptId, priorEpochFenced: true, originalOnlyRetryAllowed: true, receiptId: "fixture-absence" };
    },
    async deliverOriginal(input, intent) {
      deliveries += 1;
      if (deliveries === 1) oldAttempt = intent.attemptId;
      const response = await fetch("http://127.0.0.1:" + port, {
        method: "POST", body: JSON.stringify({ input, intent }), signal: AbortSignal.timeout(2000),
      });
      return response.json();
    },
  };
  let inbox = openCallbackCustody(file, { verify: verifier, receiver, epoch: "fixture-epoch-1" });
  assert.deepEqual(await inbox.accept({ verified: false, data: original }), { statusCode: 403 });
  const held = await inbox.accept({ verified: true, data: original });
  assert.equal(held.statusCode, 202);
  assert.equal(held.state, "PENDING");
  assert.deepEqual(await inbox.accept({ verified: true, data: original }), held);
  assert.deepEqual(await inbox.accept({ verified: true, data: { ...original, guardId: "other-guard" } }), { statusCode: 409 });
  assert.equal((await inbox.advance(held.custodyId)).state, "UNKNOWN");
  assert.equal(deliveries, 1);
  inbox.close();

  // A new connection reopens the durable database while the listener remains down.
  inbox = openCallbackCustody(file, { verify: verifier, receiver, epoch: "fixture-epoch-2" });
  assert.equal(inbox.check(held.custodyId).fingerprint, held.fingerprint);
  assert.equal((await inbox.advance(held.custodyId)).state, "UNKNOWN");
  assert.equal(deliveries, 1, "no blind resend");
  await delay(outageMs);
  assert.ok(Date.now() - started >= outageMs);

  await listen(port, async (req, reply) => {
    const parts = [];
    for await (const chunk of req) parts.push(chunk);
    const { input, intent } = JSON.parse(Buffer.concat(parts));
    assert.deepEqual(input, original);
    assert.equal(intent.custodyId, held.custodyId);
    assert.equal(intent.fingerprint, held.fingerprint);
    assert.equal(intent.epoch, "fixture-epoch-2");
    writes += 1;
    assert.notEqual(intent.attemptId, oldAttempt);
    const accepted = { state: "ORIGINAL_ACCEPTED", custodyId: intent.custodyId,
      fingerprint: intent.fingerprint, priorEpoch: intent.epoch, attemptId: intent.attemptId, receiptId: "fixture-receiver-ack" };
    receiverDb.prepare("INSERT INTO receipts (id, receipt) VALUES (?, ?)").run(intent.custodyId, JSON.stringify(accepted));
    reply.socket.destroy(); // Commit is visible to the original owner, HTTP ACK is lost.
  });
  absentProof = true;
  assert.equal((await inbox.advance(held.custodyId)).state, "PENDING");
  absentProof = false;
  const challenger = openCallbackCustody(file, { verify: verifier, receiver, epoch: "fixture-competitor" });
  await Promise.all([inbox.advance(held.custodyId), challenger.advance(held.custodyId)]);
  challenger.close();
  assert.equal(writes, 1);
  assert.equal(deliveries, 2);
  assert.equal(inbox.check(held.custodyId).state, "UNKNOWN");
  inbox.close();

  receiverDb.close();
  receiverDb = new DatabaseSync(receiverDbPath);
  inbox = openCallbackCustody(file, { verify: verifier, receiver, epoch: "fixture-epoch-3" });
  assert.equal((await inbox.advance(held.custodyId)).state, "DELIVERED");
  assert.equal((await inbox.advance(held.custodyId)).state, "DELIVERED");
  assert.equal((await inbox.accept({ verified: true, data: original })).state, "DELIVERED");
  assert.deepEqual([deliveries, writes], [2, 1]);
  inbox.close();
  t.diagnostic(JSON.stringify({ minimumOutageMs: outageMs, ingressRestarted: true, receiverAcknowledgmentsLost: 1,
    localReceiverExecution: writes, confirmedSameFingerprint: true }));
});

test('restart discovers an unacknowledged inbox commit and a failed original read cannot starve the next row', async t => {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'callback-page-'));
  const file = join(dir, 'inbox.db');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const original = { issuer: 'owner', tenant: 'tenant', actor: 'actor', route: 'padel-day:confirm',
    guardId: 'original-guard', providerReceipt: 'receipt' };
  const writes = [];
  const deps = { verify: x => x, epoch: 'owner-1', receiver: {
    readOriginal() { throw Error('offline'); },
    deliverOriginal(input, intent) {
      writes.push(input.originalKey);
      if (input.originalKey === 'first') throw Error('lost');
      return { state: 'ORIGINAL_ACCEPTED', custodyId: intent.custodyId, fingerprint: intent.fingerprint,
        priorEpoch: intent.epoch, attemptId: intent.attemptId, receiptId: 'receiver-proof' };
    },
  } };
  assert.throws(() => openCallbackCustody(':memory:', deps));
  const prior = openCallbackCustody(file, deps);
  const first = await prior.accept({ ...original, originalKey: 'first' });
  await prior.advance(first.custodyId);
  await prior.accept({ ...original, originalKey: 'second' });
  prior.close();
  const next = openCallbackCustody(file, { ...deps, epoch: 'owner-2' });
  try {
    assert.equal((await next.drain(1))[0].state, 'UNAVAILABLE');
    const [delivered] = await next.drain(1);
    assert.equal(delivered.receiptId, 'receiver-proof');
    assert.equal(next.check(delivered.custodyId).state, 'DELIVERED');
    assert.deepEqual(writes, ['first', 'second']);
  } finally { next.close(); }
});

test('raw Viva ACK follows durable encrypted fanout, both legs reconcile independently across handoff', async t => {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'callback-wire-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'wire.db');
  const key = randomBytes(32);
  const bytes = Buffer.from('{"message":  "sensitive-fixture-only"}\n');
  const expiresAt = Date.now() + 60000;
  const signature = input => createHmac('sha256', key).update(input).digest('hex');
  const sends = [];
  let proof;
  const deps = { key, epoch: 'one',
    verify({ headers, body }) {
      if (!headers.includes(signature(body))) return null;
      return { issuer: 'owner', originalKey: 'fixture-key', expiresAt, signature: Buffer.from(signature(body)) };
    },
    receiver: {
      deliverOriginal(original, intent) {
        assert.deepEqual(original.body, bytes);
        assert.equal(original.signature.toString(), signature(bytes));
        sends.push(original.leg);
        const accepted = { state: 'ORIGINAL_ACCEPTED', custodyId: intent.custodyId, fingerprint: intent.fingerprint,
          priorEpoch: intent.epoch, attemptId: intent.attemptId, receiptId: original.leg + '-receipt' };
        if (original.leg === 'relay') { proof = accepted; throw Error('Lost ACK after commit'); }
        return accepted;
      },
      readOriginal(original) { assert.equal(original.leg, 'relay'); return proof; },
    },
  };
  const old = openVivaCallbackCustody(file, deps);
  const server = createServer(vivaCallbackHandler(old)).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const call = (body, sig = signature(body)) => fetch('http://127.0.0.1:' + server.address().port + '/vivatest',
    { method: 'POST', headers: { 'x-fixture-signature': sig }, body });
  assert.equal((await call(bytes, 'forged')).status, 403);
  const db = new DatabaseSync(file);
  db.exec("CREATE TRIGGER fixture_fail BEFORE INSERT ON callback_inbox WHEN (SELECT count(*) FROM callback_inbox)=1 BEGIN SELECT RAISE(ABORT,'disk error'); END;");
  assert.equal((await call(bytes)).status, 503);
  assert.equal(db.prepare('SELECT count(*) AS n FROM viva_originals').get().n, 0);
  db.exec('DROP TRIGGER fixture_fail');
  for (const trigger of [
    'BEFORE INSERT ON viva_originals BEGIN SELECT RAISE(IGNORE); END',
    "AFTER INSERT ON viva_originals BEGIN UPDATE viva_originals SET sealed='corrupt'; END",
  ]) {
    db.exec('CREATE TRIGGER fixture_bad_original ' + trigger);
    assert.equal((await call(bytes)).status, 503);
    assert.equal(db.prepare('SELECT count(*) AS n FROM callback_inbox').get().n, 0);
    db.exec('DROP TRIGGER fixture_bad_original');
  }
  assert.deepEqual(await (await call(bytes)).json(), { ok: true, accepted: true });
  assert.equal((await call(bytes)).status, 200);
  assert.equal((await call(Buffer.from('different'))).status, 409);
  assert.equal(db.prepare('SELECT count(*) AS n FROM callback_inbox').get().n, 2);
  assert.ok(!JSON.stringify(db.prepare('SELECT * FROM viva_originals').get()).includes('sensitive-fixture'));
  db.close();
  assert.throws(() => openVivaCallbackCustody(file, { ...deps, key: randomBytes(32) }), /mismatch/);
  const next = openVivaCallbackCustody(file, { ...deps, epoch: 'two' });
  assert.deepEqual((await next.drain()).map(x => x.state), ['PENDING', 'PENDING']);
  assert.deepEqual(sends, []);
  assert.equal(old.handoff('two'), true);
  assert.equal((await call(bytes)).status, 503);
  assert.equal(old.handoff('three'), false);
  assert.equal(next.handoff('one'), false);
  assert.deepEqual((await old.drain()).map(x => x.state), ['PENDING', 'PENDING']);
  old.close();
  assert.deepEqual((await next.drain()).map(x => x.state), ['UNKNOWN', 'DELIVERED']);
  assert.deepEqual(sends, ['relay', 'cup-support']);
  next.close();
  const reopened = openVivaCallbackCustody(file, { ...deps, epoch: 'two' });
  assert.equal((await reopened.drain())[0].receiptId, 'relay-receipt');
  assert.deepEqual(await reopened.drain(), []);
  assert.equal(sends.length, 2);
  reopened.close();
});

test('expired unsent originals remain in durable review without redelivery', async t => {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'callback-expired-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'wire.db');
  const expiresAt = Date.now() + 150;
  const deps = { key: randomBytes(32), epoch: 'one',
    verify: () => ({ issuer: 'owner', originalKey: 'key', signature: randomBytes(8), expiresAt }),
    receiver: { readOriginal: assert.fail, deliverOriginal: assert.fail } };
  const writer = openVivaCallbackCustody(file, deps);
  const event = { method: 'POST', target: '/vivatest', body: Buffer.from('original') };
  assert.equal((await writer.accept(event)).statusCode, 200);
  await delay(175);
  const rows = await writer.drain();
  assert.deepEqual(rows.map(row => row.state), ['REVIEW', 'REVIEW']);
  writer.close();
  const next = openVivaCallbackCustody(file, deps);
  assert.equal(next.check(rows[0].custodyId).state, 'REVIEW');
  assert.deepEqual(await next.drain(), []);
  next.close();
});
