import type { CommunityTypeSettings } from "../community-policy.ts";

export const TIME_FOR_FRIENDS_LEAGUE_START_TS = Date.parse("2026-12-01T00:00:00+03:00");
export const TIME_FOR_FRIENDS_LEAGUE_DIVISION_ID = "time-for-friends";
export const TIME_FOR_FRIENDS_LEAGUE_TITLE = "Итог Лиги";
export const TIME_FOR_FRIENDS_LEAGUE_SETTINGS: CommunityTypeSettings = {
  divisions: [{ id: TIME_FOR_FRIENDS_LEAGUE_DIVISION_ID, name: "Лига «Время на друзей»", minLevel: 0, maxLevel: 10 }],
};

const communityIds = new Set([
  "community_1786627839487_котельники-время-на-друзей-d-d",
  "community_1786627783536_котельники-время-на-друзей-с-с",
  "community_1785703858733_селигерская-время-на-друзей-d-d",
  "community_1784208972440_друзья-селигерская",
  "community_1793890048492_лига-селигерская-с-с",
  "community_1795688380437_лига-селигерская-время-на-друзей-d-d",
  "community_1786627631697_сколково-время-на-друзей-d-d",
  "community_1788421701659_сколково-время-на-друзей-d-c",
  "community_1786627573705_сколково-время-на-друзей-с-с",
  "community_1785705202985_терехово-время-на-друзей-d-d",
  "community_1785705236579_терехово-время-на-друзей-с-с",
  "community_1792919917417_лига-терехово-время-на-друзей-c-c",
  "community_1795375856490_лига-терехово-время-на-друзей-d-d",
  "community_1786627728140_ясенево-время-на-друзей-d-d",
  "community_1786627681751_ясенево-время-на-друзей-с-с",
  "community_1786628869454_питер-время-на-друзей-с-с",
  "community_1791537031496_питер-лига-время-на-друзей",
  "community_1795722290432_питер-лига-время-на-друзей-d-ультрановички",
  "community_1791536951160_питер-лига-время-на-друзей",
  "community_1786629067291_сириус-время-на-друзей-d-d",
  "community_1786629019275_сириус-время-на-друзей-с-с",
]);

export function isTimeForFriendsLeague(community: {
  id?: unknown;
  communityType?: unknown;
  typeSettings?: unknown;
} | null): boolean {
  if (!community || typeof community.id !== "string" || !communityIds.has(community.id)
    || community.communityType !== "LEAGUE") return false;
  const divisions = (community.typeSettings as CommunityTypeSettings | undefined)?.divisions;
  return Array.isArray(divisions) && divisions.length === 1
    && divisions[0]?.id === TIME_FOR_FRIENDS_LEAGUE_DIVISION_ID;
}

interface TimeForFriendsLeagueExercise {
  exerciseId: string;
  directionId: string;
  stationId: string;
  startsAt: string;
}

export function readTimeForFriendsLeagueExercise(value: unknown, exerciseId: string): TimeForFriendsLeagueExercise | null {
  const proof = value as Partial<TimeForFriendsLeagueExercise> | null;
  if (!exerciseId || proof?.exerciseId !== exerciseId || typeof proof.directionId !== "string" || !/^[1-9]\d*$/.test(proof.directionId)
    || typeof proof.stationId !== "string" || !proof.stationId.trim() || typeof proof.startsAt !== "string"
    || !/(?:Z|[+-]\d{2}:\d{2})$/i.test(proof.startsAt) || !Number.isFinite(Date.parse(proof.startsAt))) return null;
  return { exerciseId, directionId: proof.directionId, stationId: proof.stationId, startsAt: proof.startsAt };
}
