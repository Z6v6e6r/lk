import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { build } from 'esbuild';

// Execute the actual details loader and preview hook with synthetic API responses.
// Extracting the component region keeps unrelated booking/payment effects out of this test.
const source = fs.readFileSync('src/components/games/GamesPage.tsx', 'utf8');
const start = source.indexOf('  const canCurrentUserCheckSplitSubscriptionsInDetails =');
const end = source.indexOf('  const shouldShowCurrentUserLeaveActionInDetails =', start);
assert.ok(start > 0 && end > start);
const periodStart = source.indexOf('  const joinPeriod =');
const periodEnd = source.indexOf('  const detailsSplitOrdinaryPricing =', periodStart);
assert.ok(periodStart > 0 && periodEnd > periodStart && periodEnd < start);
const fixtureSource = `
import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {gameSubscriptions,restrictPrivateJoin} from './src/components/games/privateGameAccess';
import {zavidovoPeriod} from './src/utils/zavidovoBooking';
import {useSubscriptionPricePreview} from './src/components/games/useSubscriptionPricePreview';
import {createJoinSubscriptionPriceTarget} from './src/components/games/subscriptionPricePreview';
const fetchJoinSubscriptions = () => globalThis.loadSubscriptions();
const apiFetchSubscriptioName = (...args) => globalThis.loadName(...args);
const toFiniteNumber = value => value == null ? null : Number(value);
const buildComparableIdSet = values => new Set(values);
const filterSplitCategoryCompatibleSubscriptions = values => values;
const excludeDeclaredResidencyFromVisitOptions = values => values;
const discoverResidencyGameSubscriptions = async (_snapshot, ordinary) => ordinary;
const readAuthToken = () => globalThis.token;
const profileSessionCurrent = () => readAuthToken() === 'synthetic-session';
const listenForResidency = callback => {
 globalThis.residencyReady = callback;
 return () => { globalThis.residencyReady = undefined; };
};
const loadingPay=false, gameCreationPending=false, splitSubscriptionsEnabled=false, matrixSelectedId=null;
const loadSplitSubscriptions=()=>{throw Error('unexpected CREATE reload')};
const normalizeComparableId = value => String(value || '').trim();
const resolveSplitSubscriptionDisplayName = (s,names) => names[s.subscriptionId] || s.name;
const formatSplitSubscriptionValidityLabel = () => 'synthetic expiry';
const SPLIT_OPEN_GAME_EXERCISE_TYPE_ID = 1613, SPLIT_OPEN_GAME_DIRECTION_ID = 4588;
const detailsSplitShareAmount = null;
export function useFixture(props) {
 const {activeGameRecord,profileId,profilePhone,updatingGameMeta,updatingGameRoster,joiningSplitPayment,leavePendingMessage=null} = props;
 const gameRecordId=activeGameRecord.id, detailsDateKey=activeGameRecord.booking.date;
 const detailsDurationMinutes=activeGameRecord.booking.durationMinutes, detailsSplitPaymentMetadata=activeGameRecord.metadata.splitPayment;
 const isReadOnlySyntheticGame=false,isDetailsSplitPaymentGame=true,isCurrentUserOrganizerByDetails=false;
 const hasCurrentUserIdentityInDetails=Boolean(profileId),isCurrentUserConfirmedParticipant=false,isCurrentUserInWaitlist=false;
 const ownInvoiceHold=Boolean(props.ownInvoiceHold),hasCurrentUserActiveSplitPayment=false,detailsHasFreeSlots=true,subscriptionUsageShadowEnabled=false,step='details';
 const [detailsSplitSubscriptionsLoading,setDetailsSplitSubscriptionsLoading]=useState(false);
 const [detailsSplitSubscriptionsError,setDetailsSplitSubscriptionsError]=useState(null);
 const [detailsSplitSubscriptions,setDetailsSplitSubscriptions]=useState([]);
 const [detailsSplitSubscriptionNamesById,setDetailsSplitSubscriptionNamesById]=useState({});
 const detailsSplitSubscriptionRequestRef=useRef(0);
 ${source.slice(periodStart,periodEnd)}
 ${source.slice(start,end)}
 return {options:detailsSplitSubscriptionOptions,loading:detailsSplitSubscriptionsLoading,error:detailsSplitSubscriptionsError,
 canJoin:canCurrentUserJoinSplitGameInDetails,preview:detailsJoinPricePreview,retry:loadDetailsSplitSubscriptions};
}`;
const bundle = await build({stdin:{contents:fixtureSource,loader:'ts',resolveDir:process.cwd()},bundle:true,write:false,
 format:'cjs',platform:'node',external:['react'],logLevel:'silent',plugins:[{name:'fixture-api',setup(builder){
 builder.onResolve({filter:/utils\/apiClient$/},()=>({path:'api',namespace:'fixture'}));
 builder.onResolve({filter:/utils\/analytics$/},()=>({path:'analytics',namespace:'diagnostic-fixture'}));
 builder.onLoad({filter:/.*/,namespace:'diagnostic-fixture'},()=>({contents:'export const trackClientError = () => {};'}));
 builder.onLoad({filter:/.*/,namespace:'fixture'},()=>({contents:'export const apiFetchSubscriptionPricePreview=(...args)=>globalThis.loadPreview(...args);'}));
}}]});
const tick=()=>new Promise(resolve=>setImmediate(resolve));
function harness() {
 let cursor=0,dirty=false,effects=[],now=Date.parse('2030-01-01T00:00:00Z'),timerId=0;
 const hooks=[],timers=new Map(),subscriptions=[],names=[],previews=[];
 const same=(a,b)=>a&&a.length===b.length&&a.every((value,index)=>Object.is(value,b[index]));
 const React={
  useState(initial){const i=cursor++;if(!hooks[i])hooks[i]={value:initial};return[hooks[i].value,value=>{hooks[i].value=typeof value==='function'?value(hooks[i].value):value;dirty=true;}];},
  useRef(initial){const i=cursor++;if(!hooks[i])hooks[i]={value:{current:initial}};return hooks[i].value;},
  useMemo(factory,deps){const i=cursor++;if(!same(hooks[i]?.deps,deps))hooks[i]={deps,value:factory()};return hooks[i].value;},
  useCallback(callback,deps){return React.useMemo(()=>callback,deps);},
  useEffect(callback,deps){const i=cursor++;if(same(hooks[i]?.deps,deps))return;effects.push(()=>{hooks[i]?.cleanup?.();hooks[i]={deps,cleanup:callback()};});},
 };
 const context=vm.createContext({token:'synthetic-session',module:{exports:{}},exports:{},AbortController,
 require:name=>{assert.equal(name,'react');return React;},Date:class extends Date{static now(){return now;}},performance:{now:()=>now},
 setTimeout:(callback,delay)=>{timers.set(++timerId,{at:now+delay,callback});return timerId;},clearTimeout:id=>timers.delete(id),
 loadSubscriptions:()=>new Promise(resolve=>subscriptions.push({resolve})),
 loadName:id=>{names.push(id);return Promise.resolve({data:{sertName:'Subscription '+id}});},
 loadPreview:(target,ids,signal)=>{previews.push({target,ids,signal});return Promise.resolve({data:{quotes:ids.map(subscriptionId=>({
 subscriptionId,selectionKey:JSON.stringify([target.targetKind,target.gameId,target.startsAt,target.durationMinutes]),
 status:'AVAILABLE',basePriceMinor:37500,amountMinor:26250,freeMinutes:60,paidMinutes:target.durationMinutes-60,reasonCode:'ALLOWED',evaluatedAt:now,expiresAt:now+30000,
 })),serverTimeMs:now}});},
 });
 vm.runInContext(bundle.outputFiles[0].text,context);
 const h={subscriptions,names,previews,result:null,
 ready:()=>context.residencyReady?.(),switchSession:()=>{context.token='different-session';},props:{profileId:'actor-a',profilePhone:'synthetic-phone',updatingGameMeta:false,
 updatingGameRoster:false,joiningSplitPayment:false,activeGameRecord:{id:'game-a',booking:{date:'2030-01-01',timeFrom:'07:00',
 studioId:'studio-a',roomId:'room-a',durationMinutes:90},metadata:{splitPayment:{exerciseTypeId:1613,directionId:4588}}}},
 render(){let n=0;do{assert.ok(++n<30,'render loop');cursor=0;dirty=false;effects=[];h.result=context.module.exports.useFixture(h.props);effects.forEach(f=>f());}while(dirty);return h.result;},
 async flush(){for(let i=0;i<3;i++){await tick();h.render();}},
 async resolve(index=subscriptions.length-1,ids=['a','b'],error=null){subscriptions[index].resolve({error,data:error?null:{content:ids.map(subscriptionId=>({subscriptionId,name:subscriptionId}))}});await h.flush();},
 async advance(ms){now+=ms;for(const [id,timer]of [...timers])if(timer.at<=now){timers.delete(id);timer.callback();}await h.flush();},
 unmount(){hooks.forEach(hook=>hook.cleanup?.());},
 };
 h.render();return h;
}

test('unpaid Viva seat blocks a new checkout before or after a roster refresh', async () => {
 const h=harness();await h.resolve();h.props.ownInvoiceHold=true;h.render();
 assert.equal(h.result.canJoin,false);
 h.unmount();
});

test('new game/metadata object instances do not reload options or reset received prices',async()=>{
 const h=harness();await h.resolve();await h.advance(300);
 assert.equal(h.result.preview.state,'available');const names=h.result.options.map(o=>o.name).join(',');
 for(let i=0;i<5;i++){
  h.props.activeGameRecord={...structuredClone(h.props.activeGameRecord),updatedAt:String(i)};h.render();await h.flush();
  assert.equal(h.result.loading,false);assert.equal(h.result.options.map(o=>o.name).join(','),names);
  assert.equal(h.result.preview.state,'available');
 }
 assert.equal(h.subscriptions.length,1);assert.equal(h.names.length,2);assert.equal(h.previews.length,1);
 h.unmount();
});

test('temporary save/payment states disable joining without hiding or refetching subscriptions',async()=>{
 const h=harness();await h.resolve();await h.advance(300);
 for(const flag of ['updatingGameMeta','updatingGameRoster','joiningSplitPayment','leavePendingMessage']){
  h.props[flag]=true;h.render();assert.equal(h.result.canJoin,false);assert.equal(h.result.loading,false);
  assert.equal(h.result.options.length,2);assert.equal(h.result.preview.state,'available');
  h.props[flag]=false;h.render();assert.equal(h.result.canJoin,true);
 }
 assert.equal(h.subscriptions.length,1);assert.equal(h.previews.length,1);h.unmount();
});

test('material game/account changes reload once and never keep the old price as available',async()=>{
 const changes=[p=>p.profileId='actor-b',p=>p.profilePhone='another-synthetic-phone',p=>p.activeGameRecord.id='game-b',
 p=>p.activeGameRecord.booking.studioId='studio-b',p=>p.activeGameRecord.booking.roomId='room-b',
 p=>p.activeGameRecord.booking.date='2030-01-02',p=>p.activeGameRecord.booking.timeFrom='08:00',
 p=>p.activeGameRecord.booking.durationMinutes=120,p=>p.activeGameRecord.metadata.splitPayment.directionId=999];
 for(const change of changes){const h=harness();await h.resolve();await h.advance(300);
  h.props=structuredClone(h.props);change(h.props);h.render();assert.equal(h.subscriptions.length,2);
  assert.equal(h.result.loading,true);assert.equal(h.result.preview.state,'checking');
  await h.resolve();await h.advance(300);assert.equal(h.result.preview.state,'available');assert.equal(h.previews.length,2);h.unmount();
 }
});

test('superseded account response cannot overwrite the current account options',async()=>{
 const h=harness();h.props={...h.props,profileId:'actor-b'};h.render();
 assert.equal(h.subscriptions.length,2);await h.resolve(1,['current']);await h.resolve(0,['old']);
 assert.equal(h.result.options.map(o=>o.subscriptionId).join(','),'current');h.unmount();
});

test('failed availability waits for explicit retry rather than looping on record updates',async()=>{
 const h=harness();await h.resolve(0,[],{message:'fixture failure'});
 for(let i=0;i<3;i++){h.props.activeGameRecord=structuredClone(h.props.activeGameRecord);h.render();}
 assert.equal(h.subscriptions.length,1);assert.equal(h.result.error,'fixture failure');
 const retry=h.result.retry();assert.equal(h.subscriptions.length,2);await h.resolve(1);await retry;h.render();
 assert.equal(h.result.error,null);assert.equal(h.result.options.length,2);h.unmount();
});

test('refreshing the price hook for a fixed subscription list performs only one new quote',async()=>{
 const h=harness();await h.resolve();await h.advance(300);h.result.preview.refresh();h.render();await h.advance(300);
 assert.equal(h.subscriptions.length,1);assert.equal(h.names.length,2);assert.equal(h.previews.length,2);h.unmount();
});

test('both JOIN screens refresh eligibility before requesting a new price', () => {
  const invite = fs.readFileSync('src/components/games/GameJoinPage.tsx', 'utf8');
  assert.match(invite, /onRefresh=\{\(\) => \{ void loadSplitSubscriptionOptions\(\).then\(joinPricePreview.refresh\)/);
  assert.match(source, /onRefresh=\{\(\) => \{ void loadDetailsSplitSubscriptions\(\).then\(detailsJoinPricePreview.refresh\)/);
});

test('pending subscription join is shown as a retryable status instead of a roster error',()=>{
 assert.match(source,/presentation\.kind === "PENDING_CONFIRMATION"/);
 assert.match(source,/setDetailsSplitJoinPending\(\{/);
 assert.match(source,/setDetailsSplitJoinPending\(null\)/);
 assert.match(source,/detailsSplitJoinPending\.subscriptionId/);
 assert.match(source,/className="game-empty details-roster-join-status" role="status" aria-live="polite"/);
 assert.match(source,/Проверить снова/);
 // A pending decision must reach the status slot; only non-pending decisions use the error slot.
 const branchStart=source.indexOf('presentation.kind === "PENDING_CONFIRMATION"');
 const branchEnd=source.indexOf('const subscriptionDecisionNotice = preferredPaymentMode === "subscription"');
 assert.ok(branchStart>0&&branchEnd>branchStart);
 const branch=source.slice(branchStart,branchEnd);
 assert.match(branch,/\} else \{\s*setGameRosterError\(presentationMessage\);\s*\}/);
 assert.doesNotMatch(branch,/setGameRosterError\(presentationMessage\);\s*\}\s*else \{\s*setDetailsSplitJoinPending/);
});

test('pending retry stays bound to the game it was raised for',()=>{
 // The pending status carries an actionable retry button, so it must never survive a switch to
 // another game: the stored game id is part of the state and gates the rendered block.
 assert.match(source,/gameId: string \| null;/);
 assert.match(source,/gameId: gameRecordId,/);
 assert.match(source,/detailsSplitJoinPending && detailsSplitJoinPending\.gameId === gameRecordId/);
 const renderStart=source.indexOf('className="game-empty details-roster-join-status"');
 assert.ok(renderStart>0);
 const gateStart=source.lastIndexOf('{detailsSplitJoinPending',renderStart);
 assert.ok(gateStart>0&&gateStart<renderStart);
 assert.match(source.slice(gateStart,renderStart),/detailsSplitJoinPending\.gameId === gameRecordId/);
});

test('Zavidovo clears stale subscription options while keeping the opening share payable', async () => {
 const h = harness();
 await h.resolve();
 await h.advance(300);
 assert.equal(h.result.options.length, 2);
 const select = date => {
  h.props.activeGameRecord.booking = { ...h.props.activeGameRecord.booking, date,
   studioId: '35a83a42-cf68-4c1c-ba1a-7fb5f1c744e9' };
  h.render();
 };
 select('2026-12-25');
 await h.advance(300);
 assert.equal(h.result.options.length, 0);
 assert.equal(h.result.canJoin, true);
 assert.equal(h.subscriptions.length, 1);
 assert.equal(h.previews.length, 1);
 select('2026-12-19');
 assert.equal(h.result.canJoin, false);
 select('2026-12-26');
 assert.equal(h.subscriptions.length, 2);
 await h.resolve();
 assert.equal(h.result.options.length, 2);
 h.unmount();
});

test('activation refreshes the open game only in the original session outside payment', async () => {
 const h=harness(); await h.resolve(); await h.advance(300);
 h.props.joiningSplitPayment=true; h.render(); h.ready();
 assert.equal(h.subscriptions.length,1);
 h.props.joiningSplitPayment=false; h.render(); h.ready();
 assert.equal(h.subscriptions.length,2);
 await h.resolve(1,['new-right']); await h.advance(300);
 assert.equal(h.result.options[0].subscriptionId,'new-right');
 assert.equal(h.previews.length,2);
 h.switchSession(); h.ready();
 assert.equal(h.subscriptions.length,2);
 h.unmount();
});

test('CREATE cannot fall back to an unconfirmed Residency after quote selection declined', async () => {
 const begin=source.indexOf('    setSelectedSplitSubscriptionId((current) => {');
 const end=source.indexOf('\n    });',begin);
 assert.ok(begin>0 && end>begin);
 const {resolveSplitSubscriptionSelectionId}=await import('../../src/components/games/splitSubscriptionAvailability.ts');
 const choose=(option,current=null)=>vm.runInNewContext(source.slice(begin,end+8),{
   splitSubscriptionPaymentOptions:[option], resolveSplitSubscriptionSelectionId,
   setSelectedSplitSubscriptionId:fn=>fn(current),
 });
 const candidate={subscriptionId:'res',residencyGameCandidate:true};
 assert.equal(choose(candidate),null);
 assert.equal(choose(candidate,'res'),'res');
 assert.equal(choose({subscriptionId:'ordinary'}),'ordinary');
});

test('failed background refresh blocks a fresh cabinet debit and keeps explicit retry available', () => {
 const panel=source.slice(source.indexOf('{!usePublicCreateWizard && splitPaymentSelected && splitHasEligibleSubscriptions && ('));
 const option=panel.slice(0,panel.indexOf('|| subscriptionUsageShadow.busy}'));
 assert.match(option,/void loadSplitSubscriptions\(\);.*Проверить снова/);
 assert.match(option,/disabled=\{!canProceedToPayment\s+\|\| loadingPay\s+\|\| splitSubscriptionsLoading\s+\|\| \(!gameCreationPending && splitPaymentAvailabilityLabelIsError\)/);
});

test('private join never shows ordinary passes for a newly marked game, legacy remains eligible', async()=>{
 const h=harness();h.props.activeGameRecord.settings={isPrivate:true};h.render();await h.resolve();
 assert.equal(h.result.options.length,2);
 h.props.activeGameRecord={...h.props.activeGameRecord,gameAccessV1:'standard'};h.render();
 assert.equal(h.result.options.length,0);
 h.props.activeGameRecord={...h.props.activeGameRecord,settings:{isPrivate:false}};h.render();
 assert.equal(h.result.options.length,2);
 h.unmount();
});
