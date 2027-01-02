import test from "node:test";
import assert from "node:assert/strict";
import { extractCommunityRatingFacts } from "../../src/services/community-rating/facts.ts";
import { buildPointsSnapshot, scoreMonth } from "../../src/services/community-rating/points.ts";
import { POINTS_START, isCurrentPointsMonth } from "../../src/services/community-rating/pointsContract.ts";
import { pointCommunities, publishPoints } from "../community_points.mjs";
import { TIME_FOR_FRIENDS_LEAGUE_SETTINGS } from "../../src/services/community-rating/timeForFriendsLeague.ts";

const now = POINTS_START + 86400000;
const entry = (place = 4, diff = 0) => ({ place, diff, start: POINTS_START, pointsFor: 200, matchesWon: 0 });
const result = (entries: ReturnType<typeof entry>[]) => {
  const { results, bonus } = scoreMonth(entries);
  return results.filter(r => r.counted).reduce((sum, r) => sum + r.points, bonus);
};
test("podium, negative differences, fourth and eighth outside top six, replacement and cancellation", () => {
  assert.deepEqual([[1,40],[2,20],[3,-10],[4,-40],[4,-160]].map(([p,d]) => result([entry(p,d)])), [490,370,240,110,-10]);
  assert.deepEqual([0,3,4,6,7,8,12].map(n => result(Array(n).fill(entry()))), [0,450,750,1050,1050,1200,1200]);
  const list = [...Array(6).fill(entry()),entry(1,40),entry(4,-40)];
  assert.equal(result(list),1540);
  assert.equal(result(list.slice(0,7)),1390);
  assert.deepEqual(scoreMonth(list),scoreMonth([...list].reverse()));
});

const members = ["a","b","c","d"].map(id => ({id, name:"Player "+id}));
function fixture() {
  const startAt = new Date(POINTS_START).toISOString();
  const post = {id:"post",communityId:"club",kind:"TOURNAMENT",relatedTournamentId:"event",startAt};
  const standings = members.map(({id,name},i) => ({
    id, name, rank:i+1, matchesPlayed:6, wins:3, pointsFor:[100,200,100,100][i], pointsAgainst:100,
  }));
  const tournament = {tournamentId:"physical",exerciseId:"event",startAt,summary:{finishedAt:new Date(now).toISOString()}, standings};
  return { community:{id:"club",members}, feedPosts:[post,{...post,id:"copy"}], games:[], visits:[],
    ratingEvents:[], ratingStates:[], tournaments:[tournament] };
}
test("month by start, unique physical events, wins before shared rank and stable repeats", () => {
  const source = fixture();
  const doc = buildPointsSnapshot(source, now, now);
  assert.equal(doc.period,"month:2027-01");
  assert.doesNotMatch(JSON.stringify([doc.rows, doc.leagueTables]), /tournamentId|eventId|physical/);
  assert.deepEqual(doc.playerTournamentPoints[0], {
    playerId: "a", tournamentId: "853cca61-4df4-4d99-9d22-3906a886ec41",
    start: POINTS_START, place: 1, diff: 0, participation: 150, placeBonus: 300, total: 450, counted: true,
  });
  assert.equal(doc.playerTournamentPoints.length, 4);
  assert.deepEqual(doc.rows.map(r => [r.playerId,r.rank,r.overallScore]),[["a",1,450],["b",2,450],["c",3,250],["d",4,150]]);
  assert.deepEqual(doc,buildPointsSnapshot(source,now,now));
  source.tournaments[0].standings[1].rank = 1;
  source.tournaments[0].standings[1].pointsFor = 100;
  assert.deepEqual(buildPointsSnapshot(source,now,now).rows.map(r=>r.rank),[1,1,3,4]);
  for (const p of source.feedPosts) p.startAt = new Date(POINTS_START - 1).toISOString();
  assert.equal(buildPointsSnapshot(source,now,now).rows.length,0);
  assert.equal(buildPointsSnapshot(source,POINTS_START-1,now).rows.length,4);
  assert.ok(isCurrentPointsMonth("2027-01",new Date(POINTS_START-1).toISOString(),true,POINTS_START));
  assert.ok(!isCurrentPointsMonth("2026-12",new Date(now).toISOString(),true,now));
});
test("no award on malformed, excluded, cancelled, unplayed or unmatched results", () => {
  for (const change of [{matchesPlayed:0},{noShow:true},{rank:null},{pointsAgainst:null},
    {pointDiff:999},{status:"DNF"},{id:"foreign",name:"Player a"}]) {
    const source = fixture();
    Object.assign(source.tournaments[0].standings[0],change);
    assert.equal(buildPointsSnapshot(source,now,now).rows.length,3,JSON.stringify(change));
  }
  const source = fixture();
  Object.assign(source.tournaments[0],{status:"cancelled"});
  assert.equal(buildPointsSnapshot(source,now,now).rows.length,0);
  assert.throws(()=>pointCommunities(["club","club"]));
  assert.throws(()=>pointCommunities([]));
});

test("monthly points reject a cancellation or reopening even with an older completion marker", () => {
  for (const change of [
    {state:"cancelled"}, {tournamentStatus:" CANCELED "}, {params:{state:"reopened"}},
    {params:{cancelled:true}}, {summary:{status:"active"}}, {summary:{tournamentStatus:"pending"}},
  ]) {
    const source = fixture();
    Object.assign(source.tournaments[0], {status:"finished"}, change);
    assert.deepEqual(buildPointsSnapshot(source,now,now).rows, [], JSON.stringify(change));
  }
});

test("finishing again after resume can leave in_progress aliases only in params", () => {
  const source = fixture();
  const tournament = source.tournaments[0];
  const finish = { ...tournament.summary, status:"completed", finished:true, manualFinish:true };
  const params = { ...finish, state:"in_progress", tournamentStatus:"in_progress" };
  Object.assign(tournament, {params, summary:{...finish}});
  assert.equal(buildPointsSnapshot(source,now,now).rows.length, 4);
  Object.assign(tournament.summary, {finished:false});
  assert.equal(buildPointsSnapshot(source,now,now).rows.length, 0);
  Object.assign(tournament.summary, finish);
  params.state = "cancelled";
  assert.equal(buildPointsSnapshot(source,now,now).rows.length, 0);
});

test("test events are excluded before checking their unfinished standings", () => {
  for (const flags of [{testMode:true}, {params:{testMode:true}}]) {
    const source = fixture();
    Object.assign(source.tournaments[0],flags,{standings:[]});
    const snapshot = buildPointsSnapshot(source,now,now);
    assert.deepEqual(snapshot.rows, []);
    assert.equal(snapshot.diagnostics.invalidRows, 0);
  }
});

test("incomplete standings cannot overwrite a monthly snapshot", async () => {
  const source = fixture();
  const docs: Record<string,unknown[]> = {
    lk_communities:[source.community], lk_community_feed:source.feedPosts, tournaments:source.tournaments,
  };
  const db = {collection(name:string) {
    return name === "community_rating_snapshots" ? {
      findOne:async()=>null, insertOne:async()=>assert.fail("unexpected write"),
    } : {find:()=>docs[name]??[]};
  }};
  const rest = source.tournaments[0].standings.slice(1);
  for (const standings of [[], undefined, [null,...rest], [[],...rest], ["",...rest]]) {
    Object.assign(source.tournaments[0], {standings});
    await assert.rejects(publishPoints({db,ids:["club"],nowTs:now,apply:true}), /POINTS_INVALID_STANDINGS/);
  }
});

test("January league accepts all published tournaments, including 5280, but not another community", () => {
  const source = fixture(), id = "community_1784208972440_друзья-селигерская";
  Object.assign(source.community,{id,communityType:"LEAGUE",typeSettings:TIME_FOR_FRIENDS_LEAGUE_SETTINGS});
  source.feedPosts.forEach(p => {p.communityId=id;});
  assert.equal(buildPointsSnapshot(source,now,now).rows.length,4);
  Object.assign(source.feedPosts[0],{timeForFriendsLeagueExercise:{
    stationId:"station",exerciseId:"event",directionId:"5280",startsAt:source.feedPosts[0].startAt,
  }});
  const doc=buildPointsSnapshot(source,now,now);
  assert.equal(doc.rows.length,4);
  assert.deepEqual(doc.rows,doc.leagueTables[0].rows);
  source.feedPosts.forEach(p => {p.communityId="different";});
  assert.equal(buildPointsSnapshot(source,now,now).rows.length,0);
});

test("official league uses the verified exercise month across duplicate publications", () => {
  const id = "community_1784208972440_друзья-селигерская";
  const december = new Date(POINTS_START - 1).toISOString();
  const january = new Date(POINTS_START).toISOString();
  for (const directionId of ["5278", "5280"]) {
    const source = fixture();
    Object.assign(source.community, { id, communityType: "LEAGUE", typeSettings: TIME_FOR_FRIENDS_LEAGUE_SETTINGS });
    source.feedPosts.forEach(post => Object.assign(post, { communityId: id, startAt: december }));
    const proof = { stationId: "station", exerciseId: "event", directionId, startsAt: january };
    Object.assign(source.feedPosts[1], { timeForFriendsLeagueExercise: proof });
    const cached = structuredClone(source);
    assert.equal(buildPointsSnapshot(source, now, now).rows.length, 4);
    assert.equal(buildPointsSnapshot(source, POINTS_START - 1, now).rows.length, 0);
    assert.deepEqual(source, cached);
    source.feedPosts.reverse();
    proof.startsAt = december;
    source.feedPosts.forEach(post => { post.startAt = january; });
    assert.equal(buildPointsSnapshot(source, now, now).rows.length, 0);
    assert.equal(buildPointsSnapshot(source, POINTS_START - 1, now).rows.length, 4);
    proof.exerciseId = "unrelated";
    assert.equal(buildPointsSnapshot(source, now, now).rows.length, 4);
    proof.exerciseId = "event";
    Object.assign(source.feedPosts[0], { archived: true });
    assert.equal(buildPointsSnapshot(source, now, now).rows.length, 4);
    Object.assign(source.feedPosts[0], { archived: false });
    Object.assign(source.feedPosts[1], { timeForFriendsLeagueExercise: { ...proof, startsAt: january } });
    assert.throws(() => buildPointsSnapshot(source, now, now), /POINTS_CONFLICTING_LEAGUE_START/);
  }
});

test("standalone publisher defaults to dry-run and rejects ambiguous or stale writes", async () => {
  const source = fixture();
  const docs: Record<string,unknown[]> = {lk_communities:[source.community],lk_community_feed:source.feedPosts,tournaments:source.tournaments};
  let saved: Record<string, unknown> | null = null;
  let writes = 0;
  const db = {collection(name:string) {
    if(name!=="community_rating_snapshots") return {find:()=>docs[name]??[]};
    return {
      findOne:async()=>saved,
      insertOne:async(doc:Record<string,unknown>)=>{writes++; saved=structuredClone(doc);return {acknowledged:true};},
      replaceOne:async()=>({acknowledged:true, matchedCount:0}),
    };
  }};
  const args = {db,ids:["club"],nowTs:now};
  assert.equal((await publishPoints(args))[0].players,4);
  assert.equal(writes,0);
  await publishPoints({...args,apply:true});
  assert.equal(writes,1);
  await assert.rejects(publishPoints({...args,apply:true}),/STALE_RUN/);
  await assert.rejects(publishPoints({...args,apply:true,nowTs:now+1}),/CONFLICT/);
  await assert.rejects(publishPoints({...args,apply:true,periodTs:POINTS_START-1}),/DRY_RUN_ONLY/);
});

import { MongoClient } from "mongodb";
test("Mongo publishes January atomically with a separate December v1 and no source mutations",
  {skip:!process.env.COMMUNITY_MONTHLY_TEST_MONGO_URI}, async t=>{
    const client = await new MongoClient(process.env.COMMUNITY_MONTHLY_TEST_MONGO_URI!).connect();
    const db = client.db("community_points_test_"+Date.now());
    t.after(async()=>{ await db.dropDatabase(); await client.close(); });
    const data = fixture();
    await db.collection("lk_communities").insertOne(data.community);
    await db.collection("lk_community_feed").insertMany(data.feedPosts);
    await db.collection("tournaments").insertMany(data.tournaments);
    const target = db.collection("community_rating_snapshots");
    await target.createIndex({communityId:1,period:1,tab:1,calculationVersion:1},{unique:true});
    const old = {communityId:"club",period:"month",tab:"overall",calculationVersion:"community-rating-v1.3.0",rows:[]};
    await target.insertOne(old);
    const args = {db,ids:["club"],apply:true,periodTs:now};
    await publishPoints({...args,nowTs:POINTS_START-1});
    const key={period:"month:2027-01"};
    assert.equal((await target.findOne(key))?.rows.length,0);
    await publishPoints({...args,nowTs:now});
    const first = await target.findOne(key);
    assert.equal(first?.rows[0].overallScore,450);
    await publishPoints({...args,nowTs:now+1});
    assert.deepEqual((await target.findOne(key))?.rows,first?.rows);
    assert.equal(await target.countDocuments(),2);
    assert.deepEqual(await target.findOne({period:"month"}),old);
    assert.deepEqual(await db.collection("tournaments").findOne({}),data.tournaments[0]);
    assert.equal(await db.collection("rating_events").countDocuments(),0);
  });

test("prewarm is temporary and malformed standings cannot replace a published result", async()=>{
  const early=new Date(POINTS_START-3600000).toISOString();
  assert.ok(!isCurrentPointsMonth("2027-01",early,true,POINTS_START+2700001));
  assert.ok(!isCurrentPointsMonth("2027-01",early,false,POINTS_START));
  const fixtureData=fixture();
  fixtureData.tournaments[0].standings[1].pointsAgainst=-1;
  const docs: Record<string,unknown[]> = {lk_communities:[fixtureData.community],lk_community_feed:fixtureData.feedPosts,tournaments:fixtureData.tournaments};
  const db={collection(name:string) {return {find:()=>docs[name]??[],findOne:async()=>null};}};
  const args={db,ids:["club"],nowTs:now};
  assert.equal((await publishPoints(args))[0].invalidRows,2);
  await assert.rejects(publishPoints({...args,apply:true}),/INVALID_STANDINGS/);
});

test("official game points use confirmed games in the selected month and exact IDs only", () => {
  const source = fixture();
  const id = "community_1784208972440_друзья-селигерская";
  const game = {
    id: "g1", participants: members, booking: { timeToIso: new Date(now).toISOString() },
    metadata: {
      teamSlots: [{id:"other",name:"Player a"}, "b", "c", "d"],
      matchResult: { status:"CONFIRMED", sets:[{ left:6, right:1 }] },
    },
  };
  const post = {id:"g",kind:"GAME",communityId:id,relatedGameId:game.id};
  const data = {...source, community:{...source.community,id,communityType:"LEAGUE",
    typeSettings:TIME_FOR_FRIENDS_LEAGUE_SETTINGS},games:[game], feedPosts:[post,{...post,id:"copy"}]};
  const read = () => buildPointsSnapshot(data,now,now).leagueGames!;
  const rows = read();
  assert.deepEqual(rows.map(r=>r.playerId).sort(),["b","c","d"]);
  assert.equal(rows.find(r=>r.playerId==="b")?.gamesWon,1);
  assert.equal(rows.find(r=>r.playerId==="c")?.gamesLost,1);
  const win = {date:"2027-01-02",setsWon:1,setsLost:0,gamesWonCount:6,gamesLostCount:1,points:12.6};
  assert.deepEqual(rows.find(r=>r.playerId==="b")?.gameResults,[win]);
  assert.deepEqual(rows.find(r=>r.playerId==="c")?.gameResults,[
    {date:"2027-01-02",setsWon:0,setsLost:1,gamesWonCount:1,gamesLostCount:6,points:-2.7},
  ]);
  const sameDay = buildPointsSnapshot({...data, games:[game,{...game,id:"g2"}],
    feedPosts:[...data.feedPosts,{...post,id:"second",relatedGameId:"g2"}]},now,now);
  assert.deepEqual(sameDay.leagueGames?.find(r=>r.playerId==="b")?.gameResults,[win,win]);
  assert.ok(rows.every(r=>r.gamesPlayed===1 && !("playerPhone" in r)));
  assert.equal(buildPointsSnapshot(data,POINTS_START-1,now).leagueGames?.length,0);
  game.metadata.teamSlots[0]="Player a";
  assert.ok(!read().some(r=>r.playerId==="a"));
  game.metadata.matchResult.status="DISPUTED";
  assert.deepEqual(read(),[]);
  assert.equal(buildPointsSnapshot(source, now, now).leagueGames,undefined);
});

test("league game contributions use the player's final monthly factor, including level changes", () => {
  const id = "community_1784208972440_друзья-селигерская";
  const source = fixture();
  for (const [count, factor] of [[1,0.6],[2,0.6],[3,0.8],[5,0.8],[6,1],[7,1]]) {
    const games = Array.from({length:count}, (_,i) => ({
      id:"match-"+i, participants:members, booking:{timeToIso:new Date(now-i*60000).toISOString()},
      metadata:{
        teamSlots:["a","b","c","d"],
        matchResult:{
          status:"CONFIRMED", sets:[{left:6,right:1}],
          ratingImpact:[{playerId:"a",delta:i===0 ? 0.023 : 0},{playerId:"c",delta:0.045}],
        },
      },
    }));
    const data = {...source,community:{...source.community,id,communityType:"LEAGUE",
      typeSettings:TIME_FOR_FRIENDS_LEAGUE_SETTINGS},games,
      feedPosts:games.map(g=>({id:g.id,kind:"GAME",communityId:id,relatedGameId:g.id}))};
    const rows = buildPointsSnapshot(data,now,now).leagueGames!;
    const winner = rows.find(row=>row.playerId==="a")!;
    assert.equal(winner.gameResults?.at(-1)?.points, Math.round(23.3*factor*1000)/1000);
    assert.equal(rows.find(row=>row.playerId==="c")?.gameResults?.[0].points,0);
    for (const row of rows) {
      assert.equal(row.gameResults?.length,count);
      assert.equal(row.gameResults?.reduce((sum,r)=>sum+Math.round(r.points!*1000),0),Math.round(row.gamesScore*1000));
      assert.ok(row.gameResults?.every(r=>!("levelDelta" in r) && !("ratingDelta" in r)));
    }
  }
});

function pairedFixture(tournamentType = "paired_americano") {
  const source = fixture();
  const pairAssignments = [["a","h"],["b","g"],["c","f"],["d","e"]];
  const players = pairAssignments.flat().sort().map(id => ({id, name:"Player "+id}));
  const standings = players.map((player,i) => {
    const diff = [40,15,-15,-40][pairAssignments.findIndex(p => p.includes(player.id))];
    return { ...player, rank:i+1, matchesPlayed:3, wins:1, pointsFor:100+diff, pointsAgainst:100 };
  });
  const tournament = { ...source.tournaments[0], tournamentType, params:{pairAssignments}, standings };
  return {...source, community:{...source.community, members:players}, tournaments:[tournament]};
}

test("fixed partners both get the full podium bonus and win regardless of individual row order", () => {
  for (const type of ["paired_americano", "paired_mexicano", "americano", "mexicano"]) {
    const source = pairedFixture(type);
    const tournament = source.tournaments[0];
    if (type === "americano") Object.assign(tournament.params,{tournamentSubtype:"paired"});
    if (type === "mexicano") Object.assign(tournament.params,{mexicanoMode:"paired"});
    const original = structuredClone(source);
    const {rows,diagnostics} = buildPointsSnapshot(source, now, now);
    assert.equal(diagnostics.invalidRows,0);
    assert.equal(rows.length,8);
    tournament.params.pairAssignments.forEach((pair,index) => {
      for (const id of pair) {
        const r = rows.find(row=>row.playerId===id)!;
        assert.deepEqual([r.bestPlace,r.overallScore,r.monthlyPoints.wins,r.rank],
          [index+1,[490,365,235,110][index],index===0?1:0,1+2*index]);
      }
    });
    assert.deepEqual(source,original);
  }
});

test("v1 retains individual ranks and v2 uses pair seed for a complete tie without matches", () => {
  const source = pairedFixture();
  const tournament = source.tournaments[0];
  for (const row of tournament.standings) row.pointsFor = 100;
  source.feedPosts.forEach(post => {post.relatedTournamentId = tournament.tournamentId;});
  const legacy = extractCommunityRatingFacts(source).find(r=>r.playerId==="h" && r.eventType==="tournament");
  assert.ok(legacy?.eventType==="tournament");
  assert.equal(legacy.metrics.place,8);
  assert.equal(buildPointsSnapshot(source,now,now).rows.find(r=>r.playerId==="h")?.bestPlace,1);
  tournament.tournamentType = "americano_classic";
  assert.equal(buildPointsSnapshot(source,now,now).rows.find(r=>r.playerId==="h")?.bestPlace,8);
});

test("pair place is determined before member filtering, using the tournament sort mode", () => {
  const source = pairedFixture();
  const tournament = source.tournaments[0];
  Object.assign(tournament.params,{standingsSortMode:"total_points"});
  for(const row of tournament.standings) {
    if (["d","e"].includes(row.id)) Object.assign(row,{totalPoints:200});
  }
  source.community.members = source.community.members.filter(p => p.id==="h");
  const {rows} = buildPointsSnapshot(source,now,now);
  assert.deepEqual(rows.map(r=>[r.playerId,r.bestPlace,r.overallScore]),[["h",2,390]]);
});

test("pair ties use head-to-head from completed cycles only, then pair seed", () => {
  const source = pairedFixture();
  const tournament = source.tournaments[0];
  for (const row of tournament.standings) row.pointsFor = 100;
  const round = (score1:number,score2:number) => ({matches:[{pair1:["a","h"],pair2:["b","g"],score1,score2}]});
  Object.assign(tournament.params,{pairedAmericanoCycles:{
    version:1,number:2,revision:1,roundsPerCycle:1,completedCycles:1,phase:"finished",
  }});
  Object.assign(tournament,{rounds:[round(9,11),round(20,0)]});
  const {rows} = buildPointsSnapshot(source,now,now);
  assert.deepEqual(rows.map(r=>[r.playerId,r.bestPlace]).sort(), [
    ["a",2],["b",1],["c",3],["d",4],["e",4],["f",3],["g",1],["h",2],
  ]);
});

test("ambiguous pairs and inconsistent rounds block publication without individual fallback", async () => {
  for (const change of [
    {params:{}}, {params:{pairAssignments:[["a","a"]]}},
    {params:{pairAssignments:[["a","h"],["b","g"],["c","f"],["a","e"]]}},
    {params:{pairAssignments:[["a","h"],["b","g"],["c","f"],["d","other"]]}},
    {params:{pairedAmericanoCycles:{version:0}}},
    {rounds:[{matches:[{pair1:["a","b"],pair2:["g","h"],score1:10,score2:10}]}]},
  ]) {
    const source = pairedFixture();
    const tournament = source.tournaments[0];
    if (change.params?.pairedAmericanoCycles) Object.assign(tournament.params, change.params);
    else Object.assign(tournament,change);
    const doc = buildPointsSnapshot(source,now,now);
    assert.deepEqual(doc.rows,[]);
    assert.ok(doc.diagnostics.invalidRows>0);
    const docs: Record<string,unknown[]> = {
      lk_communities:[source.community], lk_community_feed:source.feedPosts, tournaments:source.tournaments,
    };
    const db = {collection:(name:string)=>({find:()=>docs[name]??[],findOne:async()=>null,
      insertOne:async()=>assert.fail("unexpected write")})};
    await assert.rejects(publishPoints({db,ids:["club"],nowTs:now,apply:true}), /POINTS_INVALID_STANDINGS/);
  }
});
