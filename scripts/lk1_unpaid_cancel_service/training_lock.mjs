// Appended to the cursor module only in the 147 TRAINING profile.
import { spawnSync } from 'node:child_process';
import fsPromises from 'node:fs/promises';
import { constants as flags } from 'node:fs';

export async function acquireScanLock(file, dir) {
  if (dir !== '/var/lib/padlhub-lk1-unpaid-cancel'
    || file !== dir + '/scan-cursor-recovery-2026-11-11T10-54-48-077Z.json'
    || await fsPromises.realpath(dir) !== dir) throw Error('SCAN_LOCK_CONFIG_INVALID');
  const parent = await fsPromises.lstat(dir);
  if (!parent.isDirectory() || (parent.mode & 0o077) || parent.uid !== process.getuid()) throw Error('SCAN_LOCK_DIRECTORY');
  const name = dir + '/scan-worker.lock';
  const handle = await fsPromises.open(name, flags.O_RDWR | flags.O_CREAT | flags.O_NOFOLLOW | flags.O_NONBLOCK, 0o600);
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n || (stat.mode & 0o077n) !== 0n
      || stat.uid !== BigInt(process.getuid())) throw Error('SCAN_LOCK_UNSAFE');
    const lock = spawnSync('/usr/bin/flock', ['-x', '-n', '-E', '73', '3'],
      { stdio: ['ignore', 'ignore', 'ignore', handle.fd], timeout: 5000 });
    if (lock.status !== 0) throw Error(lock.status === 73 ? 'SCAN_LOCK_HELD' : 'SCAN_LOCK_UNAVAILABLE');
    const current = await fsPromises.lstat(name, { bigint: true });
    if (current.dev !== stat.dev || current.ino !== stat.ino) throw Error('SCAN_LOCK_REPLACED');
    return { close: () => handle.close(), device: String(stat.dev), inode: String(stat.ino) };
  } catch (error) {
    await handle.close();
    throw error;
  }
}
