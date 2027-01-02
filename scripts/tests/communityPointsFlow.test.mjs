import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import vm from "node:vm";
import { buildSync } from "esbuild";
import { patchPoints, patchViewerPoints } from "../patch_community_points.mjs";
import { POINTS_START, POINTS_VERSION } from "../../src/services/community-rating/pointsContract.ts";

const z = "f7982bef49db88f7";
const script = fs.readFileSync("scripts/patch_nodered_communities_flow.mjs","utf8");
const shared = script.split("const commonHelpers = String.raw`")[1].split("\n`;")[0];
const fn = name => shared + script.split("const " + name + " = `${commonHelpers}")[1].split("\n`;")[0];
const monthly = buildSync({entryPoints:["src/services/community-rating/monthlyContract.ts"],
  bundle:true,format:"iife",globalName:"CommunityMonthly",write:false,target:"es2022"}).outputFiles[0].text;
const pub = "community_monthly_20261005_";
const person = name => "community_player_rating_" + name + "_20260811";
const read = file => fs.readFileSync("scripts/nodered_community_"+file+".js","utf8");
const mock = [
  {id:"d76eb463cd34bdef",func:fn("fnRankingQuery")},
  {id:"c33fafb4f5484966",func:fn("fnRankingSnapshotResponse")},
  ...["prepare","community","response"].map(name=>({id:person(name),func:read("player_rating_nodes/fn_community_player_rating_"+name)})),
  {id:person("snapshot_find"),type:"mongodb4",clientNode:"db"},
  {id:pub+"community",outputs:3,wires:[[],[],[]],func:monthly+read("monthly_nodes/community")},
  {id:pub+"monthly_find",type:"mongodb4",collection:"community_monthly_reports",clientNode:"db",operation:"find"},
  {id:pub+"monthly_response",func:monthly+read("monthly_nodes/monthly_response")},
  {id:pub+"catch",type:"catch",scope:[pub+"monthly_find"]},
].map(n=>({z,type:"function",...n}));
const base = process.env.POINTS_TEST_FLOW ? JSON.parse(fs.readFileSync(process.env.POINTS_TEST_FLOW,"utf8")) : mock;
const flow = patchPoints(base,["club"]);
function run(id,msg,at=POINTS_START) {
  class Clock extends Date {
    constructor(...args){ super(...(args.length ? args : [at])); }
    static now(){return at;}
  }
  const node=flow.find(n=>n.id===id);
  return vm.runInNewContext("(function(msg){"+node.func+"\n})(msg)",{msg,Date:Clock},{timeout:1000});
}
const row={playerId:"a",playerName:"Test",rank:1,overallScore:490,tournamentScore:490,
  monthlyPoints:{bonus:0,wins:1,privateField:"hidden",results:[{start:POINTS_START,points:490,counted:true,diff:40,place:1}]}};
const result = {date:"2027-01-01",setsWon:2,setsLost:1,gamesWonCount:13,gamesLostCount:10};
const game = {playerId:"g",playerName:"G",gamesPlayed:1,gamesScore:5,privateField:"hidden",
  gameResults:[{...result,points:5,gameId:"hidden",phone:"hidden",ratingDelta:0.02}]};
const snapshot={leagueGames:[game],period:"month:2027-01",month:"2027-01",communityId:"club",calculationVersion:POINTS_VERSION,
  rows:[row],leagueTables:[],tab:"overall",updatedAtTs:POINTS_START,updatedAt:new Date(POINTS_START).toISOString()};
const club={id:"club",visibility:"OPEN",members:[{id:"a"}]};
const request=()=>({req:{query:{points:"default"}},_communityRatingCtx:{communityId:"club",period:"all",tab:"overall"},payload:[club]});
test("date and scope gated, previous contract preserved, no fallback after cutover",()=>{
  assert.equal(flow.length,base.length+1);
  assert.throws(()=>patchPoints(flow,["club"]));
  assert.equal(run("d76eb463cd34bdef",request(),POINTS_START-1)[0].payload.period,"all");
  assert.equal(run("d76eb463cd34bdef",{...request(),req:{query:{}}})[0].payload.period,"all");
  const msg=run("d76eb463cd34bdef",request())[0];
  assert.equal(msg.payload.period,"month:2027-01");
  const direct=request();
  direct._communityRatingCtx.period="month";
  direct.req.query={};
  assert.equal(run("d76eb463cd34bdef",direct)[0].payload.period,"month:2027-01");
  const outside=request();
  outside.payload=[{...club,id:"not-enabled"}];
  outside._communityRatingCtx.communityId="not-enabled";
  assert.equal(run("d76eb463cd34bdef",outside)[0].payload.period,"all");
  const response = (docs,ts=POINTS_START)=>run("c33fafb4f5484966",{...msg,payload:docs},ts)[0];
  assert.equal(response([]).statusCode,503);
  assert.equal(response([snapshot],POINTS_START+2700001).statusCode,503);
  assert.equal(response([{...snapshot,month:"2026-12"}]).statusCode,503);
  assert.equal(response([snapshot]).payload.rows[0].overallScore,490);
  assert.equal(response([snapshot]).payload.period,"month");
});
test("exact player has minimal metrics only, absent membership rejected",()=>{
  const msg=run(person("prepare"),{req:{params:{communityId:"club",playerId:"a"},query:{period:"month"}}})[0];
  assert.equal(run(person("community"),{...msg,payload:[{...club,members:[]} ]})[1].statusCode,404);
  const query=run(person("community"),{...msg,payload:[club]})[0];
  assert.equal(query.payload.period,snapshot.period);
  const reply=run(person("response"),{...query,payload:[snapshot]});
  assert.equal(reply.payload.rating.overallScore,490);
  assert.doesNotMatch(JSON.stringify(reply.payload),/hidden|playerName|phone|gameResults|leagueGames/i);
});
test("public top 20 preserves visibility and does not expose breakdown or IDs",()=>{
  const msg={req:{query:{}},_communityMonthly:{route:"monthly",communityId:"club",nowTs:POINTS_START}};
  const blocked=run(pub+"community",{...msg,payload:[{...club,visibility:"CLOSED"}]});
  assert.ok(blocked.some(m=>m?.statusCode===403));
  const query=run(pub+"community",{...msg,payload:[club]})[3];
  assert.equal(query.payload[0].period,snapshot.period);
  const reply=run(pub+"monthly_response",{...query,payload:[{...snapshot,rows:Array(22).fill(row)}]});
  assert.equal(reply.payload.items.length,20);
  assert.equal(reply.payload.items[0].overallScore,490);
  assert.doesNotMatch(JSON.stringify(reply.payload),/playerId|monthlyPoints|hidden|gameResults|leagueGames/);
});

test("month selection keeps the existing ACL and rejects wrong periods, prewarm and unfinished archives", () => {
  const feb = Date.parse("2027-02-01T00:00:00+03:00");
  const select = (month, tab="tournaments", visibility="OPEN") => run("d76eb463cd34bdef", {
    req: {query:{points:"month",pointsMonth:month}}, _verifiedCommunityActor: {id:"a"},
    _communityRatingCtx:{communityId:"club",period:"month",tab},
    payload:[{...club,visibility}],
  }, feb);
  assert.equal(select("2027-01","tournaments","CLOSED")[1].statusCode,403);
  for (const month of ["2026-12","2027-00","2027-03","2027-01x",["2027-01"],{$ne:null}]) {
    assert.equal(select(month)[1].statusCode,400);
  }
  assert.equal(select("2027-01","games")[1].statusCode,400);
  const msg = select("2027-01")[0];
  assert.equal(msg.payload.period,"month:2027-01");
  const doc = {...snapshot,prewarm:false};
  const response = data => run("c33fafb4f5484966",{...msg,payload:[data]},feb+3600000)[0];
  assert.equal(response(doc).statusCode,503);
  const closed = {...doc, updatedAtTs:feb, updatedAt:new Date(feb).toISOString()};
  assert.equal(response({...closed,prewarm:true}).statusCode,503);
  assert.equal(response({...closed,communityId:"other"}).statusCode,503);
  assert.equal(response(closed).payload.leagueGames[0].gamesScore,5);
  assert.equal(response(closed).payload.leagueGames[0].privateField,undefined);
  assert.deepEqual(structuredClone(response(closed).payload.leagueGames[0].gameResults), [{...result,points:5}]);
  const readResults = (gameResults, gamesScore=5) => structuredClone(response({...closed,leagueGames:[
    {...game,gamesPlayed:gameResults.length,gamesScore,gameResults},
  ]}).payload.leagueGames[0].gameResults);
  for (const points of [undefined, null, "5", NaN, Infinity, {phone:"hidden"}, 6, 5.0001]) {
    assert.deepEqual(readResults([{...result,points}]),[result]);
  }
  assert.deepEqual(readResults([{...result,points:5},result]),[result,result]);
  const valid = [7.7,-2.7,0].map(points=>({...result,points}));
  assert.deepEqual(readResults(valid),valid);
  assert.deepEqual(readResults(valid,4),[result,result,result]);
  for (const gameResults of [undefined, [], [null], [result,result], [{...result,date:"2027-02-01"}],
    [{...result,date:"2027-01-32"}], [{...result,setsLost:-1}], [{...result,setsWon:{phone:"hidden"}}]]) {
    const item = response({...closed,leagueGames:[{...game,gameResults}]}).payload.leagueGames[0];
    assert.equal(item.gameResults,undefined);
    assert.equal(item.gamesScore,5);
  }
  assert.equal(response(closed).payload.month,"2027-01");
  const current = run("d76eb463cd34bdef",request())[0];
  assert.equal(run("c33fafb4f5484966",{...current,payload:[doc]})[0].payload.leagueGames,undefined);
  assert.equal(run("c33fafb4f5484966",{...current,payload:[{...doc,rows:[],prewarm:true}]})[0].statusCode,503);
});

test("monthly private reads require a verified member even on untyped clubs", () => {
  const hidden = {...club,visibility:"CLOSED"};
  const rank = actor => run("d76eb463cd34bdef", {
    ...request(), payload:[hidden], _verifiedCommunityActor:actor,
    _communityRatingCtx:{...request()._communityRatingCtx,clientId:"a"},
  });
  const player = actor => run(person("community"), {
    payload:[hidden], _verifiedCommunityActor:actor,
    _communityPlayerRating:{communityId:"club",period:"month",tab:"tournaments",playerId:"a"},
  });
  for (const actor of [undefined, {id:"other"}, {phone:"a"}, {id:" "}]) {
    assert.equal(rank(actor)[1].statusCode,403);
    assert.equal(player(actor)[1].statusCode,403);
  }
  const actor = {id:"a"};
  const list = rank(actor)[0], one = player(actor)[0];
  assert.equal(list.payload.period,snapshot.period);
  assert.equal(one.payload.period,snapshot.period);
  assert.equal(run("c33fafb4f5484966",{...list,payload:[snapshot]})[0].headers["Cache-Control"],"private, no-store");
  assert.equal(run(person("response"),{...one,payload:[snapshot]}).headers["Cache-Control"],"private, no-store");
});

test("public month retains the games total but hides individual matches from nonmembers", () => {
  for (const actor of [undefined,{id:"other"},{id:"a"}]) {
    const query = run("d76eb463cd34bdef", {
      req:{query:{points:"month",pointsMonth:"2027-01",clientId:"a"}},
      _communityRatingCtx:{communityId:"club",period:"month",tab:"tournaments",clientId:"a"},
      _verifiedCommunityActor:actor, payload:[club],
    })[0];
    const value = run("c33fafb4f5484966",{...query,payload:[snapshot]})[0].payload.leagueGames[0];
    assert.equal(value.gamesScore,5);
    assert.equal(Array.isArray(value.gameResults),actor?.id==="a");
  }
});

test("v2 personal tournament export requires one verified active member, even in an open club", () => {
  const members = [{ id: "a", status: "ACTIVE" }];
  const award = { tournamentId: "853cca61-4df4-4d99-9d22-3906a886ec41", start: POINTS_START,
    place: 1, diff: 40, participation: 150, placeBonus: 300, total: 490, counted: false };
  const doc = { ...snapshot, prewarm: false, playerTournamentPoints: [
    { ...award, playerId: "a", provider: "hidden" }, { ...award, playerId: "hidden" },
  ] };
  const respond = ({actor = "a", list = members, clientId = "a", data = doc, query = {}, failure = false} = {}) => {
    const [msg, err] = run("d76eb463cd34bdef", {
      req: { query: { points: "month", pointsMonth: "2027-01", viewerPoints: "1", ...query } },
      _verifiedCommunityActor: { id: actor }, _communityPolicyAuthFailure: failure,
      _communityRatingCtx: { communityId: "club", period: "month", tab: "tournaments", clientId },
      payload: [{...club, members: list}],
    });
    return err || run("c33fafb4f5484966", { ...msg, payload: [data] })[0];
  };
  const reply = respond();
  assert.equal(reply.statusCode, 200);
  assert.equal(reply.headers["Cache-Control"], "private, no-store");
  assert.deepEqual(JSON.parse(JSON.stringify(reply.payload)), { communityId: "club", playerId: "a",
    month: snapshot.month, calculationVersion: POINTS_VERSION, updatedAt: snapshot.updatedAt, results: [award] });
  for (const options of [{actor: ""}, {actor: "other"}, {clientId: "other"}, {failure: true}, {list: []},
    {list: [...members, ...members]}, {list: [{id:"a", status:"LEFT"}]}, {list: [{...members[0], archived:true}]}])
    assert.equal(respond(options).statusCode, 403);
  for (const data of [snapshot, {...doc, prewarm:true}, {...doc, playerTournamentPoints: Array(2).fill(doc.playerTournamentPoints[0])},
    {...doc, playerTournamentPoints:[{...award, playerId:"a", total:640}]}])
    assert.equal(respond({data}).statusCode, 503);
  assert.equal(respond({query:{playerId:"other"}}).statusCode, 400);
  const normal = respond({query:{viewerPoints:undefined}});
  assert.equal(normal.payload.rows.length, 1);
  assert.doesNotMatch(JSON.stringify(normal.payload), /tournamentId|playerTournamentPoints|853cca61/);
  assert.throws(() => patchViewerPoints(flow), /DRIFT/);
  assert.throws(() => patchViewerPoints([...flow, flow[0]]), /DRIFT/);
});
