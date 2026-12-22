import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { BSON, MongoClient } from 'mongodb';
import { lk1VivaBinding } from '../lib/lk1LiveGatewayGuard.mjs';
import { createLk1VivaServiceToken } from '../lib/lk1VivaServiceToken.mjs';
import { digest, parseTargets, syncSplitGame } from '../lib/splitGameSync.mjs';

const check = ok => { if (!ok) throw Error('STOP'); };

function bindings() {
  const file = '/root/.node-red/flows.json';
  const stat = fs.lstatSync(file);
  check(stat.isFile() && stat.uid === 0 && !(stat.mode & 0o077));
  const sources = JSON.parse(fs.readFileSync(file, 'utf8')).filter(n => n.id === '4e820638cc39c730');
  const mongo = sources[0];
  check(sources.length === 1 && mongo.type === 'mongodb4-client' && mongo.dbName === 'games'
    && /^mongodb(?:\+srv)?:\/\//.test(mongo.uri) && digest(mongo.uri) === process.env.SPLIT_GAME_MONGO_SHA256);
  const online = JSON.parse(execFileSync('/usr/local/bin/pm2', ['jlist'], {
    encoding: 'utf8', timeout: 8000, maxBuffer: 10000000, stdio: ['ignore', 'pipe', 'ignore'],
  })).filter(p => p.name === 'node-red');
  check(online.length === 1 && online[0].pm2_env.status === 'online' && online[0].pid > 0);
  const binding = lk1VivaBinding(online[0]);
  check(binding && binding.sha256 === process.env.LK1_UNPAID_CANCEL_BINDING_SHA256);
  const [tokenUrl, clientId, username, password] = binding.values;
  return { uri: mongo.uri, pid: online[0].pid, config: { tokenUrl, clientId, username, password } };
}

function targets() {
  const stat = fs.lstatSync('targets.json');
  check(stat.isFile() && stat.uid === 0 && !(stat.mode & 0o077));
  return parseTargets(fs.readFileSync('targets.json'), process.env.SPLIT_GAME_TARGETS_SHA256);
}

function savePreimage(game) {
  const bytes = BSON.serialize(game);
  const path = '/var/lib/lk1-split-game-sync/' + digest(bytes) + '.bson';
  if (!fs.existsSync(path)) fs.writeFileSync(path, bytes, { flag: 'wx', mode: 0o600, flush: true });
  check(fs.readFileSync(path).equals(bytes));
}

async function run() {
  const [mode = '--shadow', ...approved] = process.argv.slice(2);
  const closure = mode === '--review-attended' || mode === '--close-attended';
  check(closure || ['--shadow', '--batch', '--sync'].includes(mode));
  check(mode === '--batch' ? approved.length === 2 && approved.every(key => /^[a-f0-9]{64}$/.test(key))
    && approved[0] !== approved[1] : mode === '--close-attended'
    ? approved.length === 1 && /^[a-f0-9]{64}$/.test(approved[0]) : !approved.length);
  const apply = mode !== '--shadow';
  const scope = targets(), initial = bindings();
  const token = createLk1VivaServiceToken({ readConfig: () => initial.config, timeoutMs: 8000 });
  const client = new MongoClient(initial.uri, { retryWrites: false, serverSelectionTimeoutMS: 5000,
    socketTimeoutMS: 10000, readPreference: 'primary', readConcern: { level: 'majority' } });
  try {
    await client.connect();
    const db = client.db('games'), games = db.collection('lk_games');
    const opts = { maxTimeMS: 5000 };
    async function read(path) {
      check((closure && /^\/api\/v1\/transactions\/[a-f0-9-]{36}$/.test(path))
        || /^\/api\/v1\/exercises\/[a-f0-9-]{36}(?:\/bookings\?showCancelled=true&size=200&page=0)?$/.test(path));
      const response = await fetch('https://api.vivacrm.ru' + path, { method: 'GET', redirect: 'error',
        signal: AbortSignal.timeout(6000), headers: { Authorization: 'Bearer ' + await token(), Accept: 'application/json' } });
      if (response.status === 401) token.invalidate();
      check(response.status === 200);
      return response.json();
    }
    if (closure) {
      check(scope[0].leaveDigest === null && scope[1].leaveDigest);
      const { closeAttendedLeave } = await import('../lib/closeAttendedLeave.mjs');
      const result = await closeAttendedLeave(scope[1], {
        db, client, read, approved: approved[0],
        prepare: bytes => {
          check(mode === '--close-attended' && bindings().pid === initial.pid);
          targets();
          const file = '/var/lib/lk1-split-game-sync/leave-' + digest(bytes) + '.backup';
          fs.writeFileSync(file, bytes, { flag: 'wx', mode: 0o600, flush: true });
          check(fs.readFileSync(file).equals(bytes));
        },
      });
      console.log(JSON.stringify(result));
      return;
    }
    const rows = await games.find({ id: { $in: scope.map(t => t.gameId) } }, opts).limit(3).toArray();
    check(rows.length === scope.length && scope.every(t => rows.some(g => g.id === t.gameId)));
    const results = [], plans = [];
    async function processGame(t, index, write) {
      const game = rows.find(g => g.id === t.gameId);
      const start = Date.now();
      try {
        return await syncSplitGame(game, t, {
          apply: write, now: Date.now, approved: approved[index], preview: plan => plans.push(plan),
          read,
          findLeave: _id => db.collection('lk_game_leave_operations').findOne({ _id }, opts),
          prepare: () => {
            check(write && bindings().pid === initial.pid);
            targets();
            savePreimage(game);
          },
          update: (filter, change, options) => {
            check(write && Date.now() - start < 30000);
            return games.updateOne(filter, change, { ...options, ...opts });
          },
          reload: _id => games.findOne({ _id }, opts),
        });
      } catch {
        return 'unverified';
      }
    }
    // Before the first write, recheck both approved plans. Each write also
    // rechecks its plan and uses an independent full-document compare-and-set.
    if (mode === '--batch') {
      for (const [i, t] of scope.entries()) check((await processGame(t, i, false)).startsWith('would_'));
    }
    for (const [i, t] of scope.entries()) {
      results.push(await processGame(t, i, apply));
      if (mode === '--batch' && !results.at(-1).startsWith('synced_')) {
        process.exitCode = 2;
        break;
      }
    }
    console.log(JSON.stringify({ mode, results, ...(apply ? {} : { plans }) }));
    if (results.includes('unverified') || results.includes('conflict')) process.exitCode = 2;
  } finally {
    await client.close();
  }
}
run().catch(() => { console.error('SPLIT_GAME_SYNC_STOPPED'); process.exitCode = 1; });
