import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { isAbsolute, dirname } from "node:path";
import { lstatSync, realpathSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

const digest = value => createHash("sha256").update(value).digest("hex");
const text = value => typeof value === "string" && /^[A-Za-z0-9._:-]{1,160}$/.test(value);
const routes = new Set(["padel-day:confirm", "padel-day:release"]);

function envelope(input) {
  const { issuer, tenant, actor, route, originalKey, guardId, providerReceipt } = input ?? {};
  if (![issuer, tenant, actor, originalKey, guardId, providerReceipt].every(text) || !routes.has(route)) {
    throw new TypeError("Invalid verified callback envelope");
  }
  const key = JSON.stringify([issuer, tenant, actor, route, originalKey]);
  const body = JSON.stringify({ issuer, tenant, actor, route, originalKey, guardId, providerReceipt });
  return { key: digest(key), fingerprint: digest(body), body };
}

export function openCallbackCustody(path, options) {
  return openInbox(path, options);
}

function openInbox(path, { verify, receiver, epoch }, wire) {
  if (typeof verify !== "function" || typeof receiver?.readOriginal !== "function"
      || typeof receiver?.deliverOriginal !== "function" || !text(epoch)) {
    throw new TypeError("Custody needs verified ingress, an original-only receiver and a writer epoch");
  }
  if (typeof path !== "string" || !isAbsolute(path) || path.includes("\0")) throw Error("Durable inbox path required");
  const dir = dirname(path);
  const parent = lstatSync(dir);
  if (!parent.isDirectory() || (parent.mode & 0o077) || parent.uid !== process.getuid()
    || realpathSync(dir) !== dir) throw Error("Private callback directory required");
  const file = lstatSync(path, { throwIfNoEntry: false });
  if (file && (!file.isFile() || file.nlink !== 1 || file.uid !== process.getuid())) throw Error("Invalid callback store");
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    PRAGMA busy_timeout = 1000;
    CREATE TABLE IF NOT EXISTS callback_inbox (
      event_key TEXT PRIMARY KEY,
      fingerprint TEXT NOT NULL,
      envelope TEXT NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('PENDING','UNKNOWN','DELIVERED','REVIEW')),
      attempted_by TEXT,
      attempt_id TEXT,
      terminal_receipt TEXT
    ) STRICT;
  `);
  const tag = wire?.keyTag ?? 'padel-day';
  db.exec('CREATE TABLE IF NOT EXISTS inbox_owner (id INTEGER PRIMARY KEY CHECK(id=1), tag TEXT NOT NULL) STRICT');
  db.prepare('INSERT OR IGNORE INTO inbox_owner VALUES (1, ?)').run(tag);
  if (db.prepare('SELECT tag FROM inbox_owner WHERE id=1').get().tag !== tag) {
    db.close();
    throw Error('Callback store owner or key mismatch');
  }
  if (wire) {
    db.exec(`CREATE TABLE IF NOT EXISTS viva_originals (
      id TEXT PRIMARY KEY, digest TEXT NOT NULL, sealed TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS viva_writer (id INTEGER PRIMARY KEY CHECK(id=1), epoch TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS viva_epochs (epoch TEXT PRIMARY KEY) STRICT;
    CREATE TRIGGER IF NOT EXISTS remember_viva_epoch AFTER UPDATE OF epoch ON viva_writer
      BEGIN INSERT INTO viva_epochs VALUES (NEW.epoch); END;`);
    db.prepare('INSERT OR IGNORE INTO viva_writer VALUES (1, ?)').run(epoch);
    db.exec('INSERT OR IGNORE INTO viva_epochs SELECT epoch FROM viva_writer');
  }
  const active = wire ? db.prepare('SELECT 1 FROM viva_writer WHERE id=1 AND epoch=?') : null;
  const owns = () => !active || !!active.get(epoch);
  const select = db.prepare("SELECT * FROM callback_inbox WHERE event_key = ?");
  const insert = db.prepare("INSERT INTO callback_inbox VALUES (?, ?, ?, 'PENDING', NULL, NULL, NULL) ON CONFLICT(event_key) DO NOTHING");
  const claim = db.prepare(`UPDATE callback_inbox SET state = 'UNKNOWN', attempted_by = ?, attempt_id = ?
    WHERE event_key = ? AND fingerprint = ? AND state = 'PENDING'
      ${wire ? 'AND EXISTS (SELECT 1 FROM viva_writer WHERE id=1 AND epoch=?)' : ''} RETURNING state`);
  const receipt = db.prepare(`UPDATE callback_inbox SET state = 'DELIVERED', terminal_receipt = ?
    WHERE event_key = ? AND fingerprint = ? AND state = 'UNKNOWN' AND attempted_by = ? AND attempt_id = ?
    ${wire ? 'AND EXISTS (SELECT 1 FROM viva_writer WHERE id=1 AND epoch=?)' : ''}`);
  const requeue = db.prepare(`UPDATE callback_inbox SET state = 'PENDING', attempted_by = NULL, attempt_id = NULL
    WHERE event_key = ? AND fingerprint = ? AND state = 'UNKNOWN' AND attempted_by = ? AND attempt_id = ?
    ${wire ? 'AND EXISTS (SELECT 1 FROM viva_writer WHERE id=1 AND epoch=?)' : ''}`);
  const result = row => ({ custodyId: row.event_key, state: row.state, fingerprint: row.fingerprint,
    ...(row.terminal_receipt ? { receiptId: row.terminal_receipt } : {}) });
  const scan = db.prepare("SELECT rowid, event_key FROM callback_inbox WHERE state IN ('PENDING','UNKNOWN') AND rowid > ? ORDER BY rowid LIMIT ?");
  let after = 0;

  function reconcile(key, before, proof) {
    if (proof?.fingerprint !== before.fingerprint || proof.custodyId !== key
      || proof.priorEpoch !== before.attempted_by || proof.attemptId !== before.attempt_id) return result(before);
    if (proof.state === "ORIGINAL_ACCEPTED" && text(proof.receiptId)) {
      receipt.run(proof.receiptId, key, before.fingerprint, before.attempted_by, before.attempt_id, ...(wire ? [epoch] : []));
    }
    if (proof.state === "ORIGINAL_NOT_ACCEPTED" && proof.priorEpochFenced === true
      && proof.originalOnlyRetryAllowed === true && text(proof.receiptId)) {
      requeue.run(key, before.fingerprint, before.attempted_by, before.attempt_id, ...(wire ? [epoch] : []));
    }
    return result(select.get(key));
  }

  const api = {
    async accept(context) {
      // Only a server-owned verifier may produce the persistent envelope.
      const verified = await verify(context);
      if (!verified) return { statusCode: 403 };
      const entry = envelope(verified);
      insert.run(entry.key, entry.fingerprint, entry.body);
      const current = select.get(entry.key);
      if (current.fingerprint !== entry.fingerprint) return { statusCode: 409 };
      return { statusCode: 202, ...result(current) };
    },
    async advance(key) {
      const row = select.get(key);
      if (!owns() || !row || row.state === "DELIVERED" || row.state === "REVIEW") return row ? result(row) : null;
      const original = wire ? wire.open(db, row) : JSON.parse(row.envelope);
      if (wire && row.state === "PENDING" && original.expiresAt <= Date.now()) {
        db.prepare(`UPDATE callback_inbox SET state='REVIEW' WHERE event_key=? AND state='PENDING'
          AND EXISTS (SELECT 1 FROM viva_writer WHERE id=1 AND epoch=?)`).run(key, epoch);
        return result(select.get(key));
      }
      if (row.state === "UNKNOWN") {
        // A crash or transport failure leaves the command here until authoritative reconciliation.
        return reconcile(key, row, await receiver.readOriginal(original, { ...result(row), epoch: row.attempted_by, attemptId: row.attempt_id }));
      }
      const attemptId = randomUUID();
      if (!claim.get(epoch, attemptId, key, row.fingerprint, ...(wire ? [epoch] : []))) return result(select.get(key));
      const claimed = select.get(key);
      try {
        const proof = await receiver.deliverOriginal(original, { ...result(claimed), epoch, attemptId });
        // A structured failure cannot reopen the queue without a separate original readback.
        if (proof?.state === "ORIGINAL_ACCEPTED") return reconcile(key, claimed, proof);
      } catch {
        // A socket outcome alone cannot determine whether the receiver committed.
      }
      return result(select.get(key));
    },
    async drain(limit = 32) {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 256) throw Error("Invalid callback page size");
      const page = scan.all(after, limit);
      const results = [];
      for (const row of page) {
        try {
          results.push(await this.advance(row.event_key));
        } catch {
          results.push({ custodyId: row.event_key, state: "UNAVAILABLE" });
        }
        after = row.rowid;
      }
      if (page.length < limit) after = 0;
      return results;
    },
    check(key) {
      const row = select.get(key);
      return row ? result(row) : null;
    },
    close: () => db.close(),
  };
  if (wire) {
    api.accept = context => wire.accept(context, db, insert, select);
    api.handoff = next => {
      if (!text(next) || next === epoch) return false;
      return db.prepare(`UPDATE viva_writer SET epoch=? WHERE id=1 AND epoch=?
        AND NOT EXISTS (SELECT 1 FROM viva_epochs WHERE epoch=?)`).run(next, epoch, next).changes === 1;
    };
  }
  return api;
}

// Separate store and receiver from the Padel Day commands. A notification
// receipt is never payment evidence. The owner authenticates the exact bytes
// and supplies the stable issuer key and expiry, including on signed retries.
export function openVivaCallbackCustody(path, { verify, receiver, epoch, key }) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw Error('A private 256-bit inbox key is required');
  const secret = Buffer.from(key);
  const mac = data => createHmac('sha256', secret).update(data).digest('hex');
  const legs = ['relay', 'cup-support'];
  const reject = statusCode => ({ statusCode, body: { ok: false } });
  const wire = {
    keyTag: mac('lk1-viva-callback-inbox-v1'),
    async accept({ method, target, headers, body }, db, insert, select) {
      if (target !== '/vivatest') return reject(404);
      if (method !== 'POST') return reject(405);
      if (!Buffer.isBuffer(body) || !body.length || body.length > 131072) return reject(400);
      const raw = Buffer.from(body);
      let identity;
      try { identity = await verify({ method, target, headers, body: Buffer.from(raw) }); }
      catch { return reject(503); }
      if (!text(identity?.issuer) || !text(identity.originalKey) || !Number.isSafeInteger(identity.expiresAt)
        || !Buffer.isBuffer(identity.signature) || !identity.signature.length || identity.signature.length > 8192) return reject(403);
      const { issuer, originalKey, expiresAt, signature } = identity;
      const id = mac(JSON.stringify([issuer, originalKey]));
      const fingerprint = mac(JSON.stringify([id, expiresAt, digest(raw)]));
      try {
        db.exec('BEGIN IMMEDIATE');
        if (!db.prepare('SELECT 1 FROM viva_writer WHERE id=1 AND epoch=?').get(epoch)) {
          db.exec('ROLLBACK');
          return reject(503);
        }
        const prior = db.prepare('SELECT digest FROM viva_originals WHERE id=?').get(id);
        if (prior && prior.digest !== fingerprint) { db.exec('ROLLBACK'); return reject(409); }
        if (!prior) {
          if (expiresAt <= Date.now()) { db.exec('ROLLBACK'); return reject(403); }
          const nonce = randomBytes(12);
          const cipher = createCipheriv('aes-256-gcm', secret, nonce);
          cipher.setAAD(Buffer.from(id + fingerprint));
          const original = JSON.stringify({ issuer, originalKey, expiresAt, signature: signature.toString('base64'),
            body: raw.toString('base64') });
          const encrypted = Buffer.concat([cipher.update(original), cipher.final()]);
          const sealed = Buffer.concat([nonce, cipher.getAuthTag(), encrypted]).toString('base64');
          const saved = db.prepare('INSERT INTO viva_originals VALUES (?, ?, ?)').run(id, fingerprint, sealed);
          if (saved.changes !== 1) throw Error('Callback original not committed');
        }
        for (const leg of legs) {
          const custodyId = mac(JSON.stringify([id, leg]));
          const binding = mac(JSON.stringify([fingerprint, leg]));
          const envelope = JSON.stringify({ id, leg });
          if (!prior) insert.run(custodyId, binding, envelope);
          const record = select.get(custodyId);
          if (record?.fingerprint !== binding || record.envelope !== envelope) throw Error('Missing callback leg');
          const restored = wire.open(db, record);
          if (!restored.body.equals(raw) || restored.issuer !== issuer || restored.originalKey !== originalKey
            || restored.expiresAt !== expiresAt || (!prior && !restored.signature.equals(signature))) {
            throw Error('Callback original readback mismatch');
          }
        }
        db.exec('COMMIT');
        return { statusCode: 200, body: { ok: true, accepted: true } };
      } catch {
        try { db.exec('ROLLBACK'); } catch { /* No active transaction. */ }
        return reject(503);
      }
    },
    open(db, row) {
      const { id, leg } = JSON.parse(row.envelope);
      const item = db.prepare('SELECT digest, sealed FROM viva_originals WHERE id=?').get(id);
      if (!legs.includes(leg) || row.event_key !== mac(JSON.stringify([id, leg]))
        || row.fingerprint !== mac(JSON.stringify([item.digest, leg]))) throw Error('Callback binding mismatch');
      const sealed = Buffer.from(item.sealed, 'base64');
      const cipher = createDecipheriv('aes-256-gcm', secret, sealed.subarray(0, 12));
      cipher.setAAD(Buffer.from(id + item.digest));
      cipher.setAuthTag(sealed.subarray(12, 28));
      const data = JSON.parse(Buffer.concat([cipher.update(sealed.subarray(28)), cipher.final()]).toString('utf8'));
      return { ...data, leg, body: Buffer.from(data.body, 'base64'), signature: Buffer.from(data.signature, 'base64') };
    },
  };
  return openInbox(path, { verify, receiver, epoch }, wire);
}

// Mount only at the authenticated raw HTTP boundary, before JSON parsing.
export function vivaCallbackHandler(inbox) {
  return async (req, res) => {
    const reply = (status, body = { ok: false }) => {
      res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    try {
      const chunks = [];
      let size = 0;
      for await (const chunk of req) {
        size += chunk.length;
        if (!Buffer.isBuffer(chunk) || size > 131072) return reply(413);
        chunks.push(chunk);
      }
      const result = await inbox.accept({ method: req.method, target: req.url, headers: req.rawHeaders, body: Buffer.concat(chunks) });
      reply(result.statusCode, result.body);
    } catch { reply(503); }
  };
}
