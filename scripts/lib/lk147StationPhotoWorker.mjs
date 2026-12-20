import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

const workerPath = 'scripts/rating_worker.mjs';
const publishedPath = 'scripts/lib/publishedTournamentEnrollment.mjs';
const addedModules = [
  'stationPublishedEnrollment.mjs',
  'stationMembershipLifetime.mjs',
  'stationMessageOwner.mjs',
  'stationMessageProof.mjs',
  'stationMessageRead.mjs',
  'stationMessageHistory.mjs',
  'stationMessageStream.mjs',
].map(name => 'scripts/lib/' + name);
const baselineManifestHash = '8bdcc1fa9f00615e073d9edcc815ae75aa20bd0c3cb8231065ddf7280e74f667';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

function replaceOnce(source, before, after) {
  if (source.split(before).length !== 2) throw new Error('LK147_WORKER_ANCHOR_DRIFT');
  return source.replace(before, () => after);
}

function patchWorker(source) {
  const mongoImport = 'import { MongoClient } from "mongodb";\n';
  const recoveryImport = 'import { recoverStationMessageOutbox } from "./lib/stationMessageOwner.mjs";\n';
  source = replaceOnce(source, mongoImport, mongoImport + recoveryImport);

  // The old TFF (non-published) path has neither an admission nor a full row
  // preimage. Its update may only affect communities without station custody.
  const legacyWrite = 'const result = await db.collection("lk_communities").updateOne(mutation.filter, mutation.update);';
  source = replaceOnce(source, legacyWrite, `const unowned = {
        stationMembershipLifetime: { $exists: false },
        communityMessageOutbox: { $exists: false },
        ...(process.env.LK_STATION_MEMBERSHIP_LIFETIME_ENABLED === 'true' ? { communityType: { $ne: 'STATION' } } : {}),
      };
      const result = await db.collection("lk_communities").updateOne({ $and: [mutation.filter, unowned] }, mutation.update);`);

  const nextOperation = '    const timeForFriendsEnrollment = await processTimeForFriendsAutoEnrollments(db, {';
  const recovery = `    const stationMessages = await recoverStationMessageOutbox(db, {
      dryRun, maxCommunities: 50, maxMessages: 100, deadlineMs: 10000,
    }).catch(() => {
      console.error('STATION_MESSAGE_RECOVERY_FAILED');
      return { recoveryFailed: true };
    });
`;
  source = replaceOnce(source, nextOperation, recovery + nextOperation);
  source = replaceOnce(source, '      timeForFriendsEnrollment,\n', '      stationMessages,\n      timeForFriendsEnrollment,\n');
  return replaceOnce(source, 'counts: { ledger, timeForFriendsEnrollment,', 'counts: { ledger, stationMessages, timeForFriendsEnrollment,');
}

function patchPublishedEnrollment(source) {
  const mongoImport = 'import { BSON } from "mongodb";\n';
  const helpers = 'import { bindStationPublishedEnrollment, hasStationMembershipState, stationPublishedEnrollmentBlock } from "./stationPublishedEnrollment.mjs";\n';
  source = replaceOnce(source, mongoImport, mongoImport + helpers);
  const memberCheck = '  if (array(community.members).some((m) => memberMatch(m, player))) return "ALREADY_MEMBER";';
  source = replaceOnce(source, memberCheck, `  const stationBlock = stationPublishedEnrollmentBlock(community, player.playerId, {
    lifetimeEnabled: process.env.LK_STATION_MEMBERSHIP_LIFETIME_ENABLED === 'true',
  });
  if (stationBlock) return stationBlock;
` + memberCheck);
  const mutation = 'const mutation = buildTimeForFriendsAtomicMembershipMutation(operation, nowIso);';
  source = replaceOnce(source, mutation, `const mutation = bindStationPublishedEnrollment(before, operation.playerId,
            buildTimeForFriendsAtomicMembershipMutation(operation, nowIso),
            { lifetimeEnabled: process.env.LK_STATION_MEMBERSHIP_LIFETIME_ENABLED === 'true' });`);
  const restore = '    if (hash(current) !== audit.afterSha256) throw new Error("Restore rejected community drift");';
  return replaceOnce(source, restore, `    if (hasStationMembershipState(current)) throw new Error("Restore requires station membership owner");
` + restore);
}

function readFile(root, relative) {
  if (relative !== 'package.json' && !/^(scripts|src|deploy)\/(?:[\w.-]+\/)*[\w.-]+$/.test(relative)) throw new Error('LK147_WORKER_FILE_PATH');
  if (relative.split('/').some(part => part === '.' || part === '..')) throw new Error('LK147_WORKER_FILE_PATH');
  const absolute = path.join(root, relative);
  const stat = fs.lstatSync(absolute);
  if (!stat.isFile() || fs.realpathSync(absolute) !== path.join(fs.realpathSync(root), relative)) throw new Error('LK147_WORKER_FILE_TYPE');
  return { bytes: fs.readFileSync(absolute), mode: stat.mode & 0o755 };
}

export function composeLk147StationPhotoWorker({ base, source, sourceCommit }) {
  const manifestBytes = fs.readFileSync(path.join(base, 'release-manifest.json'));
  if (digest(manifestBytes) !== baselineManifestHash) throw new Error('LK147_WORKER_MANIFEST_DRIFT');
  if (!/^[a-f0-9]{40}$/.test(sourceCommit)) throw new Error('LK147_WORKER_SOURCE_ID');
  const baseline = JSON.parse(manifestBytes);
  const files = new Map();
  for (const entry of baseline.files) {
    const file = readFile(base, entry.path);
    if (files.has(entry.path) || digest(file.bytes) !== entry.sha256) throw new Error('LK147_WORKER_BASE_FILE_DRIFT');
    files.set(entry.path, file);
  }
  for (const [name, patch] of [[workerPath, patchWorker], [publishedPath, patchPublishedEnrollment]]) {
    const file = files.get(name);
    file.bytes = Buffer.from(patch(file.bytes.toString('utf8')));
  }
  for (const name of addedModules) {
    if (files.has(name)) throw new Error('LK147_WORKER_MODULE_COLLISION');
    files.set(name, readFile(source, name));
  }
  const manifest = {
    ...baseline,
    releaseId: 'lk147-station-photo-' + sourceCommit.slice(0,12),
    generatedAt: new Date().toISOString(),
    gitSha: sourceCommit,
    runtimeEquivalent: false,
    dirtyWorktree: false,
    files: [...files].map(([name, file]) => ({ path:name, sha256:digest(file.bytes) })),
    composition: {
      kind: 'lk147-station-photo-worker-overlay-v1',
      beginWithReleaseId: baseline.releaseId,
      baselineManifestSha256: baselineManifestHash,
      changed: [workerPath, publishedPath],
      added: addedModules,
    },
    recoveryPolicy: 'Keep station-compatible recovery active after the first accepted message. Preserve the prior package for before-activation recovery.',
  };
  return { files, manifest };
}
