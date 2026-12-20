#!/usr/bin/env node
import fs from 'node:fs/promises';
import crypto from 'node:crypto';
import { createLk1VivaCancellationProvider, reconcileLk1UnpaidBooking,
  isValidLk1ZonedInstant, buildLk1UnpaidScanQuery } from './lib/lk1UnpaidBookingCancellation.mjs';
import { createLk1VivaServiceToken } from './lib/lk1VivaServiceToken.mjs';
import { createLk1LiveGatewayGuard } from './lib/lk1LiveGatewayGuard.mjs';
import { acquireLk1UnpaidScanLock, openLk1UnpaidScanCursor, scanLk1UnpaidPage } from './lib/lk1UnpaidScanCursor.mjs';
import { mongoFailure } from './lib/lk1UnpaidMongoFailure.mjs';
import { lk1FreePending } from './lib/lk1FreeCancellation.mjs';
import { createLk1FreeCancellationProvider, runLk1FreeCancellationJob } from './lib/lk1FreeCancellationWorker.mjs';

const args = process.argv.slice(2);
const value = name => { const index = args.indexOf(name); return index < 0 ? null : args[index + 1]; };
const mode = value('--mode') || process.env.LK1_UNPAID_CANCEL_MODE || 'OFF';
const cohortFrom = value('--cohort-from') || process.env.LK1_UNPAID_CANCEL_COHORT_FROM;
const tenantKey = value('--tenant') || process.env.LK1_UNPAID_CANCEL_TENANT;
const uri = process.env.LK1_UNPAID_CANCEL_MONGO_URI;
const database = process.env.LK1_UNPAID_CANCEL_DB || 'games';
const tokenFile = process.env.LK1_UNPAID_CANCEL_TOKEN_FILE;
const serviceConfigFile = process.env.LK1_UNPAID_CANCEL_VIVA_SERVICE_CONFIG_FILE;
const serviceEnvironment = {
  tokenUrl: process.env.VIVA_SERVICE_TOKEN_URL,
  clientId: process.env.VIVA_SERVICE_CLIENT_ID,
  username: process.env.VIVA_SERVICE_USERNAME,
  password: process.env.VIVA_SERVICE_PASSWORD,
};
const hasServiceEnvironment = Object.values(serviceEnvironment).some(Boolean);
const intervalMs = 120_000;
const label = key => crypto.createHash('sha256').update(String(key)).digest('hex').slice(0, 12);

if (args.includes('--help') || !args.includes('--run')) {
  process.stdout.write('Usage: node scripts/run_lk1_unpaid_booking_cancellation.mjs --run [--once] [--mode OFF|SHADOW|ENFORCE_NEW] --tenant TENANT --cohort-from RFC3339. Requires LK1_UNPAID_CANCEL_MONGO_URI and exactly one of LK1_UNPAID_CANCEL_TOKEN_FILE, LK1_UNPAID_CANCEL_VIVA_SERVICE_CONFIG_FILE, or VIVA_SERVICE_* environment; optional LK1_UNPAID_CANCEL_DB. Default OFF.\n');
  process.exit(0);
}
if (!['OFF', 'SHADOW', 'ENFORCE_NEW'].includes(mode)) throw new Error('MODE_INVALID');
if (mode === 'OFF') { process.stdout.write('{"mode":"OFF"}\n'); process.exit(0); }
if (!isValidLk1ZonedInstant(cohortFrom) || !/^[A-Za-z0-9_-]{1,64}$/.test(tenantKey || '')) throw new Error('COHORT_OR_TENANT_INVALID');
if (!uri || [Boolean(tokenFile), Boolean(serviceConfigFile), hasServiceEnvironment]
  .filter(Boolean).length !== 1) throw new Error('WORKER_CONFIGURATION_REQUIRED');
const cursorFile = process.env.LK1_UNPAID_CANCEL_CURSOR_FILE || '/var/lib/padlhub-lk1-unpaid-cancel/scan-cursor.json';
let scanLock;
try {
  scanLock = await acquireLk1UnpaidScanLock(cursorFile, process.env.STATE_DIRECTORY);
} catch (error) {
  const reason = error?.message === 'SCAN_LOCK_HELD' ? 'SCAN_LOCK_HELD' : 'SCAN_LOCK_UNAVAILABLE';
  process.stdout.write(JSON.stringify({ state: 'STOPPED', reason }) + '\n');
  process.exit(78);
}
let liveGuard;
try {
  liveGuard = mode === 'ENFORCE_NEW' ? await createLk1LiveGatewayGuard() : null;
} catch (error) {
  const restartPending = error?.code === 'LIVE_GATEWAY_RESTART_PENDING';
  process.stdout.write(JSON.stringify({ state: 'STOPPED',
    reason: restartPending ? 'LIVE_RUNTIME_RESTART_PENDING' : 'LIVE_RUNTIME_UNVERIFIED' }) + '\n');
  process.exit(restartPending ? 75 : 78);
}

async function readPrivateFile(file) {
  if (!file?.startsWith('/')) throw new Error('CREDENTIAL_FILE_INVALID');
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0) throw new Error('CREDENTIAL_FILE_INVALID');
  return fs.readFile(file, 'utf8');
}

const cutoffIso = new Date(cohortFrom).toISOString();
let cursor;
try {
  cursor = await openLk1UnpaidScanCursor({
    file: cursorFile,
    tenantKey, cohortFrom: cutoffIso,
  });
} catch {
  process.stdout.write('{"state":"STOPPED","reason":"SCAN_CURSOR_UNAVAILABLE"}\n');
  process.exit(78);
}
const invocation = process.env.INVOCATION_ID;
process.stdout.write(JSON.stringify({ state: 'SCAN_LOCK_ACQUIRED', pid: process.pid,
  device: scanLock.device, inode: scanLock.inode,
  ...(/^[a-f0-9]{32}$/.test(invocation || '') ? { invocation } : {}) }) + '\n');
const { MongoClient } = await import('mongodb');
const mongoOptions = { serverSelectionTimeoutMS: 5000, retryWrites: false };
const once = args.includes('--once');
let client;
let stopped = false;
let guardDrift = false;
let guardRestart = false;
let cursorFailure = false;
let wake = () => {};
process.on('SIGINT', () => { stopped = true; wake(); });
process.on('SIGTERM', () => { stopped = true; wake(); });
const shouldStop = () => {
  if (stopped) return true;
  const status = liveGuard?.check();
  if (status && status !== 'HEALTHY') {
    guardDrift = status === 'DRIFT';
    guardRestart = status === 'RESTART_PENDING';
    stopped = true; wake(); return true;
  }
  return false;
};
function waitForNextCycle() {
  return new Promise(resolve => {
    const timer = setTimeout(finish, intervalMs);
    function finish() { clearTimeout(timer); wake = () => {}; resolve(); }
    wake = finish;
  });
}
function reportMongoFailure(error, connecting = false) {
  const failure = mongoFailure(error);
  if (failure === 'PERMANENT' || (connecting && failure !== 'TRANSIENT')) {
    process.stdout.write('{"state":"STOPPED","reason":"MONGO_CONFIGURATION_OR_ACCESS_FAILED"}\n');
    process.exitCode = 78;
    return false;
  }
  if (failure !== 'TRANSIENT') throw error;
  process.stdout.write(JSON.stringify({
    state: once ? 'STOPPED' : 'WAITING',
    reason: 'MONGO_UNAVAILABLE',
  }) + '\n');
  if (once) process.exitCode = 75;
  return !once;
}
try {
  while (!shouldStop()) {
    try {
      client = new MongoClient(uri, mongoOptions);
      await client.connect();
      break;
    } catch (error) {
      await client?.close();
      client = undefined;
      if (!reportMongoFailure(error, true) || shouldStop()) break;
      await waitForNextCycle();
    }
  }
  if (client && !shouldStop()) {
    await runCycles();
  }
} finally {
  try { await client?.close(); } finally { await scanLock.close(); }
  if (guardDrift) {
    process.stdout.write('{"state":"STOPPED","reason":"LIVE_RUNTIME_CHANGED"}\n');
    process.exitCode = 78;
  } else if (guardRestart) {
    process.stdout.write('{"state":"STOPPED","reason":"LIVE_RUNTIME_RESTART_PENDING"}\n');
    process.exitCode = 75;
  } else if (cursorFailure) {
    process.stdout.write('{"state":"STOPPED","reason":"SCAN_CURSOR_WRITE_FAILED"}\n');
    process.exitCode = 78;
  }
}

async function runCycles() {
  const operations = client.db(database).collection('lk_subscription_daily_booking_ops');
  const token = serviceConfigFile
    ? createLk1VivaServiceToken({ readConfig: async () => JSON.parse(await readPrivateFile(serviceConfigFile)) })
    : hasServiceEnvironment
      ? createLk1VivaServiceToken({ readConfig: async () => serviceEnvironment })
      : async () => (await readPrivateFile(tokenFile)).trim();
  const provider = createLk1VivaCancellationProvider({ token });
  const freeProvider = createLk1FreeCancellationProvider({ token });
  async function scanPhase(phase, limit) {
    try {
      return await scanLk1UnpaidPage({ phase, limit, cursor, shouldStop,
        loadRows: afterId => {
          const query = phase === 'FREE' ? { tenantKey, kind: 'LK1_FREE_CANCEL_JOB_V1',
            phase: { $in: lk1FreePending }, ...(afterId ? { _id: { $gt: afterId } } : {}) }
            : buildLk1UnpaidScanQuery({ tenantKey, cohortFrom: cutoffIso, afterId, phase });
          return operations.find(query).sort({ _id: 1 }).limit(limit).toArray();
        },
        visit: async op => {
          let result;
          try { result = phase === 'FREE'
            ? mode === 'ENFORCE_NEW' ? await runLk1FreeCancellationJob({ job: op, operations,
              provider: freeProvider, shouldStop, isDatabaseFailure: error => Boolean(mongoFailure(error)) }) : { state: 'FREE_CANCEL_SHADOW' }
            : await reconcileLk1UnpaidBooking({ op, operations, provider, cohortFrom: cutoffIso, mode, shouldStop }); }
          catch (error) {
            if (mongoFailure(error)) throw error;
            result = { state: 'PRECHECK_REQUIRED',
              reason: /^[A-Z_]+$/.test(error?.message || '') ? error.message : 'READ_UNAVAILABLE' };
          }
          if (result.state !== 'SKIPPED' || !['NOT_DUE', 'PAID'].includes(result.reason)) {
            process.stdout.write(JSON.stringify({ operation: label(op._id), state: result.state,
              ...(result.reason ? { reason: result.reason } : {}) }) + '\n');
          }
        } });
    } catch (error) {
      if (error?.code !== 'SCAN_CURSOR_WRITE_FAILED') throw error;
      cursorFailure = true; stopped = true; wake();
      return 0;
    }
  }
  do {
    // Reconcile outstanding INTENT first. Together the three pages never exceed
    // 100 rows per cycle, while durable cursors survive PM2/worker restarts.
    try {
      const intents = await scanPhase('INTENT', 20);
      const free = stopped ? 0 : await scanPhase('FREE', 20);
      if (!stopped) await scanPhase('UNCLAIMED', 100 - intents - free);
    } catch (error) {
      if (!reportMongoFailure(error)) break;
    }
    if (once || stopped) break;
    // Keep retries and paged scans bounded while the database is unavailable.
    await waitForNextCycle();
  } while (!shouldStop());
}
