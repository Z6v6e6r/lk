import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

const rankingScreenSource = fs.readFileSync("src/components/cabinet/community-feed/CommunityRankingScreen.tsx", "utf8");
const communitiesSectionSource = fs.readFileSync("src/components/cabinet/CommunitiesSection.tsx", "utf8");
const ratingBreakdownSource = fs.readFileSync("src/components/levels-info/RatingBreakdownPage.tsx", "utf8");
const communityApiSource = fs.readFileSync("src/utils/communityApi.ts", "utf8");

test("ordinary period controls remain and league months use a keyboard-accessible selector", () => {
  assert.match(rankingScreenSource, /aria-label="Месяц рейтинга"/);
  assert.match(rankingScreenSource, /onChangeMonth\(Number\(event.target.value\)\)/);
  assert.match(rankingScreenSource, /renderCard\(currentUserRow, 0, true\)/);
  assert.match(rankingScreenSource, /getRatingPeriodOptions/);
  assert.match(rankingScreenSource, /id: "all", label: "Все время"/);
  assert.match(rankingScreenSource, /id: "month", label: getCommunityRatingMonthLabel\(monthStartTs\)/);
  assert.match(rankingScreenSource, /activePeriod === option\.id/);
  assert.match(rankingScreenSource, /onChangePeriod\(option\.id\)/);
});

test("community ranking frontend requests and caches by period plus rating type", () => {
  assert.match(communitiesSectionSource, /const COMMUNITY_RATING_DEFAULT_PERIOD: CommunityRatingPeriod = "all"/);
  assert.match(communitiesSectionSource, /rankingSourceType = leaguePointsEnabled \? "tournaments" : activeRankingType/);
  assert.match(communitiesSectionSource, /period: activeRankingPeriod/);
  assert.match(communitiesSectionSource, /type CommunityRankingCacheKey = `\$\{CommunityRatingPeriod\}:\$\{CommunityRankingTypeId\}:\$\{number \| "all"\}`/);
  assert.match(communitiesSectionSource, /buildCommunityRankingCacheKey\(activeRankingPeriod, rankingSourceType, rankingMonthStartTs\)/);
  assert.match(communitiesSectionSource, /activePeriod=\{activeRankingPeriod\}/);
  assert.match(communitiesSectionSource, /onChangePeriod=\{period =>/);
  assert.match(communitiesSectionSource, /setLeaguePeriodOverride\(\{ communityId: selectedCommunity.id, period \}\)/);
});

test("community ranking hides dynamics control and renders the latest change arrow on overall rows", () => {
  assert.doesNotMatch(rankingScreenSource, /\{ id: "dynamics", label: "Динамика" \}/);
  assert.match(rankingScreenSource, /activeType === "overall"/);
  assert.match(rankingScreenSource, /row\.lastRatingDelta/);
  assert.match(rankingScreenSource, /community-ranking-last-delta/);
  assert.match(rankingScreenSource, /Последнее изменение рейтинга/);
});

test("rating breakdown exposes games, tournaments, activity, and overall tabs", () => {
  assert.match(ratingBreakdownSource, /setActiveTab\("games"\)/);
  assert.match(ratingBreakdownSource, /setActiveTab\("tournaments"\)/);
  assert.match(ratingBreakdownSource, /setActiveTab\("activity"\)/);
  assert.match(ratingBreakdownSource, /setActiveTab\("overall"\)/);
  assert.match(ratingBreakdownSource, /Из чего складывается рейтинг турниров/);
  assert.match(ratingBreakdownSource, /Из чего складывается активность/);
});

test("rating UI rejects stale or versionless calculation payloads", () => {
  assert.match(communityApiSource, /calculationVersion: pickString\(payload, \["calculationVersion", "ratingVersion"\]\)/);
  assert.match(communityApiSource, /isCurrentCommunityRatingCalculationVersion\(parsed\.calculationVersion\)/);
  assert.match(communityApiSource, /query\.set\("calculationVersion", COMMUNITY_RATING_CALCULATION_VERSION\)/);
  assert.match(ratingBreakdownSource, /payload\.calculationVersion !== COMMUNITY_RATING_CALCULATION_VERSION/);
  assert.match(ratingBreakdownSource, /Рейтинг обновляется/);
});

import { leagueMonths, roundLeaguePoints, leagueStandings, participationOrder, participationStatus } from "../../src/components/cabinet/community-feed/communityRankingModel.ts";
import { matchesPointsMonth, POINTS_START } from "../../src/services/community-rating/pointsContract.ts";

test("League displays use whole points with symmetric rounding and no negative zero", () => {
  assert.deepEqual([1908.8, 1660.8, 24.8, 0.49, -0.49, 0.5, -0.5, -4.1].map(roundLeaguePoints),
    [1909, 1661, 25, 0, 0, 1, -1, -4]);
});

test("chart and selector share Moscow months across the year boundary without pre-launch history", () => {
  const jan28 = Date.parse("2028-01-01T00:00:00+03:00");
  const dec27 = Date.parse("2027-12-01T00:00:00+03:00");
  const months = leagueMonths(jan28);
  assert.deepEqual(months.slice(0, 2), [jan28, dec27]);
  assert.equal(months.length, 13);
  assert.equal(months.at(-1), POINTS_START);
  assert.deepEqual(leagueMonths(POINTS_START), [POINTS_START]);
  assert.deepEqual(leagueMonths(POINTS_START - 1), []);
});

test("league totals join by ID, include single-discipline players and rank by the unweighted sum", () => {
  const row = (id:string, tournamentScore:number, gamesScore:number, wins=0) => ({
    id, rank:0, name:"Player", tournamentScore, gamesScore, tournamentsPlayed:1,
    overallScore:0, matchesPlayed:2, matchesWon:1, matchesLost:1, monthlyPoints:{wins,bonus:0,results:[]},
  });
  const leagues = [row("a",1864,0,1),row("b",1864,0,2),row("c",1880,0)];
  const gameResults = [
    {date:"2027-01-01",setsWon:2,setsLost:1,gamesWonCount:14,gamesLostCount:12},
    {date:"2027-01-02",setsWon:1,setsLost:2,gamesWonCount:11,gamesLostCount:13},
  ];
  const games = [{...row("a",0,152),gameResults},row("b",0,64),row("d",0,1880)];
  const totals = leagueStandings(leagues,games,"overall");
  assert.deepEqual(totals.map(r=>[r.id,r.overallScore,r.rank]),[["a",2016,1],["b",1928,2],["c",1880,3],["d",1880,3]]);
  assert.equal(leagueStandings(leagues,games,"games")[0].id,"d");
  assert.deepEqual(leagueStandings(leagues,games,"tournaments").map(r=>r.id),["c","b","a"]);
  assert.equal(totals[0].gameResults,gameResults);
  assert.equal(totals[1].gameResults,undefined);
  assert.equal(leagues[0].rank,0);
});

test("archived league pages need the requested Moscow month and a post-close snapshot", () => {
  const feb = Date.parse("2027-02-01T00:00:00+03:00");
  const closed = new Date(feb).toISOString();
  assert.ok(matchesPointsMonth("2027-01",closed,false,feb+3600000,POINTS_START));
  assert.ok(!matchesPointsMonth("2027-01",new Date(feb-1).toISOString(),false,feb,POINTS_START));
  assert.ok(!matchesPointsMonth("2027-02",closed,false,feb,POINTS_START));
  assert.ok(!matchesPointsMonth("2027-02",closed,false,feb+2700001,feb));
});

test("participation track links the first eight starts including results outside the best six", () => {
  const results = [2, 1, 7, 9, 3, 5, 6, 8, 4].map((start, i) => ({ start, counted: i < 6 }));
  const track = participationOrder(results);
  assert.deepEqual(track.map(r => r.start), [1, 2, 3, 4, 5, 6, 7, 8]);
  assert.equal(track[3], results[8]);
  assert.equal(track[3].counted, false);
  assert.equal(track[7], results[7]);
  assert.equal(results[0].start, 2);
  assert.deepEqual(participationOrder([]), []);
});

test("participation progress counts towards the fourth and eighth tournaments", () => {
  assert.equal(participationStatus(0), "Ещё 4 турнира до бонуса");
  assert.equal(participationStatus(3), "Ещё 1 турнир до бонуса");
  assert.equal(participationStatus(4), "Ещё 4 турнира до бонуса");
  assert.equal(participationStatus(7), "Ещё 1 турнир до бонуса");
  assert.equal(participationStatus(8), "Оба бонуса получены");
  assert.equal(participationStatus(9), "Оба бонуса получены");
});
