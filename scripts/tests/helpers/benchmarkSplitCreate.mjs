// Offline only. Input is arrays of [stage, durationMs] without IDs, user or
// provider data. No provider, database or production graph is ever started.
import fs from 'node:fs';
import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';
import { composeCreateSpeed, ids } from '../../compose_split_create_speed.mjs';
import { journey } from './splitCreateJourney.mjs';

const bytes = fs.readFileSync(process.argv[2]);
const after = composeCreateSpeed(bytes), before = JSON.parse(bytes);
const samples = JSON.parse(fs.readFileSync(process.argv[3]));
function replay(graph, sample, wall = false) {
  const values = new Map(), costs = new Map();
  for (const [label, ms] of sample) {
    assert.ok(Number.isInteger(ms) && ms >= 0 && ms < 60000);
    const key = label.split(':')[1];
    if (!values.has(key)) values.set(key, []);
    values.get(key).push(ms);
  }
  const time = (key,n=0) => values.get(key)?.[n] ?? 0;
  let elapsed=0, reads=0, profile=0;
  const start = Date.now(), wallStart = performance.now();
  const clock = class extends Date {
    constructor(...args){ if(args.length) super(...args); else super(start+elapsed); }
    static now(){return start+elapsed;}
  };
  const delay = ms => {
    elapsed += ms;
    if (wall && ms) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,ms);
  };
  // Align each read with its own original pass even when earlier reads vanish.
  const h=journey(graph,{clock,observe(id,index,key,msg,pair) {
    if (key==='profile') profile++;
    if (id===ids.card) {
      // Estimate both NEW majority round trips using the same operation's
      // confirmation write and lookup costs. No credit for the old browser POST.
      if(index===0)delay(time('operation_confirm'));
      if(index===1)delay(time('lk1_operation_find'));
      return;
    }
    const io = (id===ids.split && [0,3].includes(index)) || (id===ids.booking && [0,1,2,3,6].includes(index));
    if (id===ids.product && index===0) {
      reads++;
      delay(time('lk1_product_identity',profile-1));
      return;
    }
    if (!io) return;
    if ((index===0 || id===ids.split) && msg.method==='GET') reads+=pair?2:1;
    const n=costs.get(key)||0;
    costs.set(key,n+1);
    let cost=time(key,n);
    if(key==='prospective_subscriptions')cost=time(key,profile-1);
    if(key==='exercise')cost=values.get(key).at(-1);
    if(key==='history_bookings')cost=values.get(key).reduce((a,b)=>a+b,0);
    if(pair)cost=Math.max(cost,time(key==='ordinary_price_studios'?'ordinary_price_subservices':'active_bookings'));
    delay(cost);
  }});
  assert.equal(h.status,200);
  assert.deepEqual(h.effects.slice(0,2),['create_exercise','booking_create']);
  assert.equal(h.body.toPayMinor,0);
  assert.equal(h.body.subscriptionVisitCount,1);
  if(graph===after)assert.equal(h.card.id,h.body.serverCardId);
  return { elapsed, reads, ...(wall ? { wallMs:Math.round(performance.now()-wallStart) } : {}) };
}
const rows=samples.map(sample=>({ before:replay(before,sample), after:replay(after,sample) }));
function summary(key){
  const a=rows.map(x=>x[key].elapsed).sort((a,b)=>a-b);
  const p=q=>a[Math.ceil(a.length*q)-1];
  return {p50:p(.5),p90:p(.9),p95:p(.95),max:a.at(-1),over10:a.filter(x=>x>=10000).length};
}
const example = process.argv.includes('--wall') ? {before:replay(before,samples[0],true),after:replay(after,samples[0],true)} : rows[0];
console.log(JSON.stringify({ n:rows.length, before:summary('before'), after:summary('after'), example,
  faster:rows.filter(r=>r.after.elapsed<r.before.elapsed).length,rows },null,2));
