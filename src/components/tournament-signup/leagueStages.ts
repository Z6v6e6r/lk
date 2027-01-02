const divisions = [
  { id: "community_1798481825412_новогодняя-лига-d-d", name: "D/D+" },
  { id: "community_1798481669570_новогодняя-лига-d-c", name: "D+/C" },
];
const start = Date.parse("2027-01-01T00:00:00+03:00");
const end = Date.parse("2027-01-12T00:00:00+03:00");

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function leagueDivision(raw: unknown, now = Date.now()) {
  if (!record(raw) || now >= end || now < start) return null;
  const ids = raw.publicationCommunityIds;
  if (!Array.isArray(ids)) return null;
  const matches = divisions.filter(division => ids.includes(division.id));
  return matches.length === 1 ? matches[0] : null;
}

export interface Stage {
  id: string;
  exerciseId: string;
  station: string;
  from: number;
  to: number;
  capacity: number;
}

export function upcomingStages(feed: unknown, community: string, event: string, exercise: string, now = Date.now()) {
  if (!record(feed) || feed.communityId !== community || !Array.isArray(feed.posts)) return [];
  const stages: Stage[] = [];
  for (const post of feed.posts) {
    const t = post?.details?.publicTournament;
    if (post?.status !== "PUBLISHED" || !t || t.id !== post.details.tournamentId
      || typeof t.id !== "string" || !/^[a-f0-9]{24}$/i.test(t.id)
      || typeof t.exerciseId !== "string" || !/^[a-f0-9-]{36}$/i.test(t.exerciseId)
      || typeof t.studioName !== "string" || !t.studioName.trim()) continue;
    const from = Date.parse(t.startsAt), to = Date.parse(t.endsAt);
    if (!(from >= start && to > from && to <= end)) continue;
    const origin = t.id === event && t.exerciseId === exercise;
    if (!origin && (t.registrationOpen !== true || !Number.isInteger(t.maxPlayers) || t.maxPlayers <= 0
      || !Number.isInteger(t.participantsCount) || t.participantsCount < 0 || t.participantsCount >= t.maxPlayers)) continue;
    stages.push({ id: t.id, exerciseId: t.exerciseId, station: t.studioName, from, to, capacity: t.maxPlayers });
  }
  const booked = stages.find(stage => stage.id === event && stage.exerciseId === exercise);
  if (!booked) return [];
  return stages.filter(stage => stage.id !== event && stage.exerciseId !== exercise
    && stage.from >= booked.to && stage.from > now).sort((a, b) => a.from - b.from);
}

export function hasStageSpace(stage: Stage, value: unknown, now = Date.now()) {
  if (!record(value) || value.id !== stage.exerciseId || value.canceled !== false || now >= stage.from
    || !record(value.studio) || value.studio.name !== stage.station
    || Date.parse(String(value.timeFrom)) !== stage.from || Date.parse(String(value.timeTo)) !== stage.to) return false;
  const { maxClientsCount, clientsCount, availableSpots } = value;
  return maxClientsCount === stage.capacity && typeof clientsCount === "number" && Number.isInteger(clientsCount)
    && clientsCount >= 0 && clientsCount < stage.capacity && Array.isArray(availableSpots)
    && availableSpots.length === stage.capacity - clientsCount && new Set(availableSpots).size === availableSpots.length
    && availableSpots.every(slot => Number.isInteger(slot) && slot > 0 && slot <= stage.capacity);
}

type Registration = { status: string; bookingId?: string | null };
type Read = { status: number | null; error?: unknown; data?: Registration | null } | null;

export function confirmedLeagueEntry(result: Registration | null, owner: Read, viva: Read) {
  // A published roster or a payment link is never proof of a player's booking.
  if (result?.status !== "REGISTERED" || !result.bookingId || !owner || !viva) return false;
  const matches = (read: NonNullable<Read>) => read.data?.status === "REGISTERED"
    && read.data.bookingId === result.bookingId;
  return [owner, viva].every(read => read.status === 200 && !read.error
    && (matches(read) || (read.data?.status === "NONE" && !read.data.bookingId)))
    && (matches(owner) || matches(viva));
}
