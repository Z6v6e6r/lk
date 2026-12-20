import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { constants } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const validCursor = value => value === null
  || (typeof value === 'string' && value.startsWith('lk1-product:') && value.length <= 2048);
const validFreeCursor = value => value === null
  || (typeof value === 'string' && value.startsWith('lk1-free-cancel-job:') && value.length <= 2048);

async function cursorDirectory(file) {
  if (!path.isAbsolute(file)) throw new Error('SCAN_CURSOR_CONFIG_INVALID');
  const dir = path.dirname(file), dirStat = await fs.lstat(dir);
  if (!dirStat.isDirectory() || dirStat.isSymbolicLink() || (dirStat.mode & 0o077) !== 0
    || dirStat.uid !== process.getuid() || await fs.realpath(dir) !== dir) {
    throw new Error('SCAN_CURSOR_DIRECTORY_UNSAFE');
  }
  return dir;
}

export async function acquireLk1UnpaidScanLock(file, stateDirectory) {
  const dir = await cursorDirectory(file);
  const lockFile = path.join(dir, 'scan-worker.lock');
  if ((stateDirectory && dir !== stateDirectory) || file === lockFile) {
    throw new Error('SCAN_LOCK_CONFIG_INVALID');
  }
  const handle = await fs.open(lockFile, constants.O_RDWR | constants.O_CREAT
    | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n || (stat.mode & 0o077n) !== 0n
      || stat.uid !== BigInt(process.getuid())) throw new Error('SCAN_LOCK_FILE_UNSAFE');
    // The child locks the inherited open file description. The parent keeps
    // that description until the worker has drained or the process exits.
    const lock = spawnSync('/usr/bin/flock', ['-x', '-n', '-E', '73', '3'],
      { stdio: ['ignore', 'ignore', 'ignore', handle.fd], timeout: 5000 });
    if (lock.status === 73) throw new Error('SCAN_LOCK_HELD');
    if (lock.status !== 0) throw new Error('SCAN_LOCK_UNAVAILABLE');
    const current = await fs.lstat(lockFile, { bigint: true });
    if (current.dev !== stat.dev || current.ino !== stat.ino) throw new Error('SCAN_LOCK_FILE_REPLACED');
    return { close: () => handle.close(), device: String(stat.dev), inode: String(stat.ino) };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

export async function openLk1UnpaidScanCursor({ file, tenantKey, cohortFrom }) {
  if (!tenantKey || !cohortFrom) throw new Error('SCAN_CURSOR_CONFIG_INVALID');
  const dir = await cursorDirectory(file);
  const blank = () => ({ schema: 1, tenantKey, cohortFrom, intentAfterId: null, unclaimedAfterId: null });
  let state = blank();
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || (stat.mode & 0o077) !== 0
      || stat.uid !== process.getuid()) throw new Error('SCAN_CURSOR_FILE_UNSAFE');
    const saved = JSON.parse(await fs.readFile(file, 'utf8'));
    if (saved?.schema !== 1 || typeof saved.tenantKey !== 'string'
      || typeof saved.cohortFrom !== 'string' || !validCursor(saved.intentAfterId)
      || !validCursor(saved.unclaimedAfterId)
      || (saved.freeCancelAfterId !== undefined && !validFreeCursor(saved.freeCancelAfterId))) throw new Error('SCAN_CURSOR_FILE_INVALID');
    if (saved.tenantKey !== tenantKey || saved.cohortFrom !== cohortFrom) {
      throw new Error('SCAN_CURSOR_COHORT_DRIFT');
    }
    state = saved;
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error;
  }
  return {
    afterId(phase) { return phase === 'FREE' ? state.freeCancelAfterId ?? null
      : state[phase === 'INTENT' ? 'intentAfterId' : 'unclaimedAfterId']; },
    async advance(phase, afterId) {
      if (!['INTENT', 'UNCLAIMED', 'FREE'].includes(phase)
        || !(phase === 'FREE' ? validFreeCursor(afterId) : validCursor(afterId))) {
        throw new Error('SCAN_CURSOR_ADVANCE_INVALID');
      }
      const next = { ...state, [phase === 'FREE' ? 'freeCancelAfterId'
        : phase === 'INTENT' ? 'intentAfterId' : 'unclaimedAfterId']: afterId };
      const temp = path.join(dir, `.lk1-unpaid-cursor-${crypto.randomBytes(8).toString('hex')}.tmp`);
      let handle;
      try {
        handle = await fs.open(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL
          | constants.O_NOFOLLOW, 0o600);
        await handle.writeFile(`${JSON.stringify(next)}\n`);
        await handle.sync();
        await handle.close();
        handle = null;
        await fs.rename(temp, file);
        const dirHandle = await fs.open(dir, constants.O_RDONLY);
        try { await dirHandle.sync(); } finally { await dirHandle.close(); }
      } catch (error) {
        await handle?.close().catch(() => {});
        await fs.unlink(temp).catch(() => {});
        throw error;
      }
      state = next;
    },
  };
}

export async function scanLk1UnpaidPage({ phase, limit, cursor, loadRows, visit, shouldStop }) {
  if (shouldStop()) return 0;
  const rows = await loadRows(cursor.afterId(phase), limit);
  if (shouldStop()) return 0;
  async function checkpoint(afterId) {
    try { await cursor.advance(phase, afterId); }
    catch { const error = new Error('SCAN_CURSOR_WRITE_FAILED'); error.code = error.message; throw error; }
  }
  for (const row of rows) {
    if (shouldStop()) break;
    await visit(row);
    if (shouldStop()) break;
    await checkpoint(row._id);
  }
  if (!shouldStop() && rows.length < limit) await checkpoint(null);
  return rows.length;
}
