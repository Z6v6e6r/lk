import { POINTS_START, POINTS_VERSION } from "../../services/community-rating/pointsContract";
import { EventRegistrationForm } from './EventRegistrationForm';
import { EXHIBITION_COMMUNITY_ID } from '../padel-jump/exhibition';
import { parseEventNotice, type EventNotice } from '../../utils/communityApi';
import { EventCommunityPanel } from './EventCommunityPanel';
import type { EventRegistration } from '../../utils/communityApi';
import { BuySupscription } from "./BuySubscription";
import {
  isTimeForFriendsLeague,
  TIME_FOR_FRIENDS_LEAGUE_DIVISION_ID,
  TIME_FOR_FRIENDS_LEAGUE_START_TS,
} from "../../services/community-rating/timeForFriendsLeague";
import { leagueStandings } from "./community-feed/communityRankingModel";
import { useCommunityRatingMonth } from "./community-feed/useCommunityRatingMonth";
import { AvatarImage } from "../UI/AvatarImage";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type FormEvent,
  type TouchEvent as ReactTouchEvent,
  type UIEvent as ReactUIEvent,
  type WheelEvent as ReactWheelEvent,
} from "react";
import { Modal } from "../UI/Modal";
import { CommunityVerifiedBadge } from "../UI/CommunityVerifiedBadge";
import {
  apiCreateSupportDialogEvent,
  apiFetchExercisesByPeriod,
  apiFetchPadelGameRecord,
  apiFetchTournamentParticipants,
  isTournamentExerciseCategory,
  type Exercise,
  type ExerciseBooking,
  type PadelGameRecord,
  type UserProfileType,
} from "../../utils/apiClient";
import {
  apiAddCommunityMember,
  apiCreateCommunityChatMessage,
  apiCreateCommunity,
  apiCreateCommunityFeedPost,
  apiCreateCommunityPostComment,
  apiFetchCommunity,
  apiFetchCommunities,
  apiFetchCommunityChatMessages,
  apiFetchCommunityFeed,
  apiFetchCommunityRanking,
  apiFetchCommunityPostThread,
  apiJoinCommunityByInvite,
  apiManageCommunityMember,
  apiSetCommunityPostReaction,
  apiUploadCommunityLogo,
  apiUpdateCommunity,
  apiUpdateCommunityFeedPost,
  buildCommunityInviteLink,
  buildCommunityLogoCandidates,
  communityErrorMessage,
  isVisibleCommunityPostKind,
  type CommunityActionResponse,
  type CommunityChatMessage,
  type CommunityConnection,
  type CommunityJoinRule,
  type CommunityMember,
  type CommunityMemberAction,
  type CommunityPost,
  type CommunityPostComment,
  type CommunityPostReaction,
  type CommunityPostThread,
  type CommunityRatingPeriod,
  type CommunityRankingResponse,
  type CommunityRecord,
  type CommunityRole,
  type CommunityVisibility,
} from "../../utils/communityApi";
import type { OpenGamesOptions } from "../../types/gamesOverlay";
import type { OpenLevelsInfoOptions } from "../../types/levelsInfoOverlay";
import type { OpenTournamentsOptions } from "../../types/tournamentsOverlay";
import {
  CUSTOM_FIELD_IDS,
  formatScoreDisplay,
  getCustomFieldValue,
  getLetterGrade,
  parseNumericLevel,
} from "../../utils/customFields";
import { CLUB_ON_SITE_BOOKING, PUBLIC_GAME_FIND_PATH } from "../../consts/api_config";
import { getGameCommunityAutopublishState } from "../../utils/gameCommunityAutopublish";
import { appendCurrentAuthModeToNavigableUrl } from "../../utils/authMode";
import { resolveTournamentSignupExerciseId } from "../../utils/tournamentExerciseId";
import { CommunityScreen } from "./community-feed/CommunityScreen";
import { CommunityChatScreen } from "./community-feed/CommunityChatScreen";
import { CommunityFab } from "./community-feed/CommunityFab";
import { CommunityRankingScreen } from "./community-feed/CommunityRankingScreen";
import { CommunityJumpRankingScreen } from "./community-feed/CommunityJumpRankingScreen";
import { usesJumpRanking } from "./community-feed/communityJumpRanking";
import type { CommunityRankingRowModel, CommunityRankingTypeId } from "./community-feed/communityRankingModel";
import type { CommunitySecondaryNavItemId } from "./community-feed/CommunitySecondaryNav";
import { CommunityTableScreen } from "./community-feed/CommunityTableScreen";
import { buildFeedEntries, type TournamentStats } from "./community-feed/feedAdapter";
import type {
  CommunityBottomNavItemId,
  FeedEntry,
  FeedFabAction,
  Game,
  News,
  NewsComment,
  NewsReaction,
  NewsThreadData,
  Tournament,
} from "./community-feed/feedTypes";

const GAME_FIND_PATH = (PUBLIC_GAME_FIND_PATH || "/finde_game").replace(/\/+$/, "") || "/finde_game";

interface CommunityFormState {
  name: string;
  visibility: CommunityVisibility;
  description: string;
  city: string;
  focusTags: string;
  minimumLevel: string;
  joinRule: CommunityJoinRule;
  rules: string;
  logoUrl: string | null;
  logoThumbUrl: string | null;
}

interface FeedFormState {
  kind: "PHOTO" | "GAME" | "TOURNAMENT";
  title: string;
  body: string;
  imageUrl: string | null;
  previewLabel: string;
  relatedGameId: string;
  relatedTournamentId: string;
}

interface FeedTournamentOption {
  tournament: Exercise;
  participants: ExerciseBooking[];
  relation: "trainer" | "participant";
}

interface FeedImageEditorState {
  source: string | null;
  zoom: number;
  focalX: number;
  focalY: number;
}

interface FeedImageDragState {
  touchX: number;
  touchY: number;
  focalX: number;
  focalY: number;
}

interface FeedImagePinchState {
  distance: number;
  zoom: number;
}

interface CommunitiesSectionProps {
  profile: UserProfileType;
  createdGames: PadelGameRecord[];
  activeBookingExerciseIds?: string[];
  onOpenGames: (options?: OpenGamesOptions) => void;
  onOpenTournaments: (options?: OpenTournamentsOptions) => void;
  onOpenLevelsInfo?: (options?: OpenLevelsInfoOptions) => void;
  onOpenHome?: () => void;
  onOpenProfile?: () => void;
  initialInviteCode?: string | null;
  initialInviteLink?: string | null;
  inviteEntryCabinetUrl?: string | null;
}

type CommunityDetailTab = "FEED" | "CHAT" | "RANKING" | "TABLE" | "SETTINGS";
type CommunityLevelFilter = "D" | "D+" | "C" | "C+" | "B" | "B+" | "A";

interface CommunityGraphNodeLayout {
  community: CommunityRecord;
  x: number;
  y: number;
  size: number;
  isBase: boolean;
  anchorId: string | null;
}

interface CommunityGraphEdgeLayout {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  stroke: string;
  strokeWidth: number;
  opacity: number;
}

interface CommunityLogoFallbackState {
  signature: string;
  index: number;
}

interface CommunityStoryMetrics {
  latestActivityTs: number | null;
}

const LEVEL_OPTIONS: CommunityLevelFilter[] = ["D", "D+", "C", "C+", "B", "B+", "A"];
const COMMUNITY_ORDER_STORAGE_KEY_PREFIX = "padlhub.communities.order.v1";
const COMMUNITY_LAST_SEEN_STORAGE_KEY_PREFIX = "padlhub.communities.last-seen.v1";
const COMMUNITY_CHAT_LAST_READ_STORAGE_KEY_PREFIX = "padlhub.communities.chat-last-read.v1";
const COMMUNITY_FEED_PAGE_SIZE = 10;
const COMMUNITY_FEED_INITIAL_BATCH_SIZE = 24;
const COMMUNITY_FEED_INITIAL_SCAN_MAX_PAGES = 4;
const COMMUNITY_FEED_INITIAL_GAME_LIMIT = 10;
const COMMUNITY_FEED_INITIAL_TOURNAMENT_LIMIT = 6;
const COMMUNITY_FEED_INITIAL_NEWS_LIMIT = 5;
const COMMUNITY_FEED_AUTOPUBLISH_REFRESH_WINDOW_MS = 1000 * 60 * 10;
const COMMUNITY_CHAT_PAGE_SIZE = 15;
const COMMUNITY_RATING_USE_BACKEND = true;
const COMMUNITY_RATING_DEFAULT_PERIOD: CommunityRatingPeriod = "all";
const COMMUNITY_SUPPORT_CHANNEL = "WEB";
const COMMUNITY_SUPPORT_CONNECTOR = "WEB_LK";
const COMMUNITY_LOGO_MAX_DIMENSION = 640;
const COMMUNITY_LOGO_MAX_BYTES = 220 * 1024;
const COMMUNITY_LOGO_INITIAL_QUALITY = 0.86;
const COMMUNITY_LOGO_MIN_QUALITY = 0.5;
const COMMUNITY_LOGO_QUALITY_STEP = 0.08;
const COMMUNITY_LOGO_FILE_ACCEPT = "image/jpeg,image/png,image/webp";
const COMMUNITY_LOGO_UNSUPPORTED_MIME_TYPES = new Set([
  "image/heic",
  "image/heif",
  "image/heic-sequence",
  "image/heif-sequence",
]);
const COMMUNITY_LOGO_UNSUPPORTED_EXTENSIONS = new Set(["heic", "heif"]);
const COMMUNITY_GRAPH_MIN_ZOOM = 0.52;
const COMMUNITY_GRAPH_MAX_ZOOM = 1.65;
const COMMUNITY_GRAPH_DEFAULT_ZOOM = 0.88;
const COMMUNITY_GRAPH_ZOOM_STEP = 0.12;
const COMMUNITY_GRAPH_BASE_NODE_SCALE = 1.5;
const COMMUNITY_GRAPH_BASE_SPACING_MULTIPLIER = 2;
const COMMUNITY_GRAPH_BASE_CLEARANCE_TO_PERCENT = 0.28;
const COMMUNITY_TOURNAMENT_LOOKAHEAD_DAYS = 14;
const COMMUNITY_TOURNAMENT_RECENT_GRACE_MS = 1000 * 60 * 60 * 6;
const COMMUNITY_TOURNAMENT_DISCOVERY_TIMEOUT_MS = 30_000;
const COMMUNITY_TOURNAMENT_STATS_TIMEOUT_MS = 6_000;
const COMMUNITY_GRAPH_CREATE_NODE = {
  left: 16,
  top: 16,
  size: 74,
} as const;
const COMMUNITY_GRAPH_SAFE_PADDING = {
  top: 52,
  right: 26,
  bottom: 54,
  left: 24,
} as const;
const EMPTY_FORM: CommunityFormState = {
  name: "",
  visibility: "OPEN",
  description: "",
  city: CLUB_ON_SITE_BOOKING ? "Новокузнецк" : "Москва",
  focusTags: "",
  minimumLevel: "C",
  joinRule: "INSTANT",
  rules: "",
  logoUrl: null,
  logoThumbUrl: null,
};

const EMPTY_FEED_FORM: FeedFormState = {
  kind: "PHOTO",
  title: "",
  body: "",
  imageUrl: null,
  previewLabel: "",
  relatedGameId: "",
  relatedTournamentId: "",
};

const EMPTY_FEED_IMAGE_EDITOR: FeedImageEditorState = {
  source: null,
  zoom: 1,
  focalX: 50,
  focalY: 50,
};
const COMMUNITY_NEWS_IMAGE_FRAME = {
  width: 319,
  height: 160,
} as const;
const COMMUNITY_NEWS_EDITOR_PREVIEW = {
  width: 319,
  height: 160,
} as const;

function buildCommunityFormStateFromRecord(community: CommunityRecord): CommunityFormState {
  return {
    name: community.name,
    visibility: community.visibility,
    description: community.description,
    city: community.city,
    focusTags: community.focusTags.join(", "),
    minimumLevel: community.minimumLevel,
    joinRule: community.visibility === "CLOSED" ? "INVITE_ONLY" : community.joinRule,
    rules: community.rules,
    logoUrl: community.logoUrl,
    logoThumbUrl: community.logoThumbUrl ?? community.logoUrl,
  };
}

function getCommunityFormLogoPreview(formState: CommunityFormState) {
  return formState.logoThumbUrl || formState.logoUrl;
}

function parseCommunityFocusTags(value: string) {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean)
    .slice(0, 6);
}

function getCommunityOrderStorageKey(profileId: string) {
  const normalizedProfileId = profileId.trim() || "guest";
  return `${COMMUNITY_ORDER_STORAGE_KEY_PREFIX}:${normalizedProfileId}`;
}

function getCommunityLastSeenStorageKey(profileId: string) {
  const normalizedProfileId = profileId.trim() || "guest";
  return `${COMMUNITY_LAST_SEEN_STORAGE_KEY_PREFIX}:${normalizedProfileId}`;
}

function getCommunityChatLastReadStorageKey(profileId: string) {
  const normalizedProfileId = profileId.trim() || "guest";
  return `${COMMUNITY_CHAT_LAST_READ_STORAGE_KEY_PREFIX}:${normalizedProfileId}`;
}

function loadCommunityOrderIds(profileId: string) {
  if (typeof window === "undefined") return [];

  try {
    const raw = window.localStorage.getItem(getCommunityOrderStorageKey(profileId));
    if (!raw) return [];

    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];

    return Array.from(new Set(
      parsed
        .map((value) => (typeof value === "string" ? value.trim() : ""))
        .filter(Boolean),
    ));
  } catch {
    return [];
  }
}

function loadPositiveNumberMap(storageKey: string) {
  if (typeof window === "undefined") return {} as Record<string, number>;

  try {
    const raw = window.localStorage.getItem(storageKey);
    if (!raw) return {};

    const parsed = JSON.parse(raw) as unknown;
    if (!isRecord(parsed)) return {};

    return Object.entries(parsed).reduce<Record<string, number>>((result, [communityId, value]) => {
      if (typeof communityId !== "string" || !communityId.trim()) return result;
      if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return result;
      result[communityId] = value;
      return result;
    }, {});
  } catch {
    return {};
  }
}

function loadCommunityLastSeenById(profileId: string) {
  return loadPositiveNumberMap(getCommunityLastSeenStorageKey(profileId));
}

function loadCommunityChatLastReadById(profileId: string) {
  return loadPositiveNumberMap(getCommunityChatLastReadStorageKey(profileId));
}

function areStringListsEqual(left: string[], right: string[]) {
  if (left.length !== right.length) return false;
  return left.every((value, index) => value === right[index]);
}

function sortCommunitiesByPreference(communities: CommunityRecord[], preferredIds: string[]) {
  const orderIndex = new Map(preferredIds.map((id, index) => [id, index]));

  return [...communities].sort((left, right) => {
    const leftOrder = orderIndex.get(left.id);
    const rightOrder = orderIndex.get(right.id);
    const leftHasOrder = typeof leftOrder === "number";
    const rightHasOrder = typeof rightOrder === "number";

    if (leftHasOrder && rightHasOrder) {
      return (leftOrder ?? 0) - (rightOrder ?? 0);
    }

    if (leftHasOrder) return -1;
    if (rightHasOrder) return 1;

    const leftTs = Date.parse(left.updatedAt ?? left.createdAt);
    const rightTs = Date.parse(right.updatedAt ?? right.createdAt);
    const leftSafeTs = Number.isFinite(leftTs) ? leftTs : 0;
    const rightSafeTs = Number.isFinite(rightTs) ? rightTs : 0;
    if (leftSafeTs !== rightSafeTs) {
      return rightSafeTs - leftSafeTs;
    }

    return left.name.localeCompare(right.name, "ru");
  });
}

function syncCommunityOrderIds(currentOrderIds: string[], communities: CommunityRecord[]) {
  const knownIds = new Set(communities.map((community) => community.id));
  const nextOrderIds = currentOrderIds.filter((communityId) => knownIds.has(communityId));

  communities.forEach((community) => {
    if (!nextOrderIds.includes(community.id)) {
      nextOrderIds.push(community.id);
    }
  });

  return nextOrderIds;
}

function getCommunityRoleLabel(role: CommunityRole) {
  if (role === "OWNER") return "владелец";
  if (role === "ADMIN") return "админ";
  if (role === "MODERATOR") return "модератор";
  return "участник";
}

function getCommunityJoinRuleLabel(joinRule: CommunityJoinRule) {
  if (joinRule === "INSTANT") return "Сразу";
  if (joinRule === "MODERATED") return "После модерации";
  return "Только по приглашению";
}

function getCommunityRolePriority(role: CommunityRole) {
  if (role === "OWNER") return 0;
  if (role === "ADMIN") return 1;
  if (role === "MODERATOR") return 2;
  return 3;
}

function canCreateTournamentFeedPost(role: CommunityRole | null | undefined) {
  return role === "OWNER" || role === "ADMIN" || role === "MODERATOR";
}

function getCommunityGraphWeight(community: Pick<CommunityRecord, "memberCount" | "members">) {
  return Math.max(community.memberCount, community.members.length, 1);
}

function getCommunityGraphConnectionId(left: string, right: string) {
  return left < right ? `${left}::${right}` : `${right}::${left}`;
}

function isPadlHubBaseCommunity(community: Pick<CommunityRecord, "name">) {
  const normalized = String(community.name || "")
    .toLowerCase()
    .replace(/[\s_.-]+/g, "");
  return normalized.includes("падлхаб")
    || normalized.includes("padlhub")
    || normalized.includes("padelhub");
}

function pickBaseCommunities(communities: CommunityRecord[]) {
  const sortByWeight = (left: CommunityRecord, right: CommunityRecord) => {
    const weightDiff = getCommunityGraphWeight(right) - getCommunityGraphWeight(left);
    if (weightDiff !== 0) return weightDiff;
    return left.name.localeCompare(right.name, "ru");
  };

  const explicit = communities.filter(isPadlHubBaseCommunity).sort(sortByWeight);
  if (explicit.length > 0) {
    return explicit;
  }

  const fallbackCount = communities.length <= 3
    ? communities.length
    : Math.min(3, Math.max(1, Math.ceil(communities.length / 4)));

  return [...communities].sort(sortByWeight).slice(0, fallbackCount);
}

function canManageCommunityMember(
  managerRole: CommunityRole | null | undefined,
  member: CommunityMember,
  profileId: string,
  profilePhone: string | null,
) {
  const isCurrentUser =
    (member.id && member.id === profileId)
    || Boolean(profilePhone && member.phone && member.phone === profilePhone);

  if (!managerRole || isCurrentUser || member.role === "OWNER") {
    return false;
  }

  if (managerRole === "OWNER") {
    return true;
  }

  return managerRole === "ADMIN" && member.role === "MEMBER";
}

function clamp(min: number, value: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getTouchDistance(
  touchA: Pick<ReactTouchEvent<HTMLDivElement>["touches"][number], "clientX" | "clientY">,
  touchB: Pick<ReactTouchEvent<HTMLDivElement>["touches"][number], "clientX" | "clientY">,
) {
  return Math.hypot(touchA.clientX - touchB.clientX, touchA.clientY - touchB.clientY);
}

function normalizePhone(value: string | null | undefined) {
  const digits = String(value || "").replace(/\D/g, "");
  if (!digits) return null;
  if (digits.length === 10) return `7${digits}`;
  if (digits.length === 11 && digits.startsWith("8")) return `7${digits.slice(1)}`;
  return digits;
}

function isCommunityPaymentRefGameId(value: string | null | undefined) {
  const normalized = String(value || "").trim().toLowerCase();
  return normalized.startsWith("pay_");
}

function resolveCommunityGameRecordId(
  relatedGameId: string | null | undefined,
  fallbackGameId: string | null | undefined,
) {
  const related = String(relatedGameId || "").trim();
  const fallback = String(fallbackGameId || "").trim();
  if (related && !isCommunityPaymentRefGameId(related)) {
    return related;
  }
  if (fallback && !isCommunityPaymentRefGameId(fallback)) {
    return fallback;
  }
  return related || fallback || "";
}

function mergeGameRecord(current: PadelGameRecord | undefined, incoming: PadelGameRecord) {
  if (!current) return incoming;

  return {
    ...current,
    ...incoming,
    organizer: incoming.organizer ?? current.organizer ?? null,
    booking: incoming.booking ?? current.booking ?? null,
    payment: incoming.payment ?? current.payment ?? null,
    settings: incoming.settings ?? current.settings ?? null,
    metadata: incoming.metadata ?? current.metadata ?? null,
    invite: incoming.invite ?? current.invite ?? null,
    participants: incoming.participants ?? current.participants ?? [],
    waitlist: incoming.waitlist ?? current.waitlist ?? [],
  };
}

function formatCommunityDate(value: string) {
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return "Недавно";
  return new Date(parsed).toLocaleDateString("ru-RU", {
    day: "2-digit",
    month: "short",
  });
}

function getInitials(name: string) {
  return name
    .split(" ")
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0] ?? "")
    .join("")
    .toUpperCase();
}

function getCommunityPostActivityTs(post: Pick<CommunityPost, "createdTs" | "publishedAt">) {
  if (typeof post.createdTs === "number" && Number.isFinite(post.createdTs) && post.createdTs > 0) {
    return post.createdTs;
  }

  const parsed = Date.parse(String(post.publishedAt || "").trim());
  return Number.isFinite(parsed) ? parsed : null;
}

function getCommunityVisibleFeedActivityTs(community: CommunityRecord) {
  if (
    typeof community.lastVisibleFeedActivityTs === "number"
    && Number.isFinite(community.lastVisibleFeedActivityTs)
    && community.lastVisibleFeedActivityTs > 0
  ) {
    return community.lastVisibleFeedActivityTs;
  }

  const parsed = Date.parse(String(community.lastVisibleFeedActivityAt || "").trim());
  return Number.isFinite(parsed) ? parsed : null;
}

function getCommunityStoryMetrics(community: CommunityRecord, posts: CommunityPost[]): CommunityStoryMetrics {
  const latestLoadedVisiblePostTs = posts.reduce<number | null>((latest, post) => {
    if (!isVisibleCommunityPostKind(post.kind)) return latest;
    const postTs = getCommunityPostActivityTs(post);
    if (postTs === null) return latest;
    if (latest === null) return postTs;
    return Math.max(latest, postTs);
  }, null);
  const latestActivityTs = [getCommunityVisibleFeedActivityTs(community), latestLoadedVisiblePostTs]
    .reduce<number | null>((latest, value) => {
      if (value === null) return latest;
      if (latest === null) return value;
      return Math.max(latest, value);
    }, null);

  return {
    latestActivityTs,
  };
}

function CommunityStoryRing({ isHighlighted }: { isHighlighted: boolean }) {
  return (
    <span
      className={`community-story-ring${isHighlighted ? " is-highlighted" : ""}`}
      aria-hidden="true"
    />
  );
}

function decodeInviteSegment(value: string) {
  const normalized = value.trim();
  if (!normalized) return "";

  try {
    return decodeURIComponent(normalized);
  } catch {
    return normalized;
  }
}

function extractInviteCode(value: string) {
  const raw = value.trim();
  if (!raw) return "";

  try {
    const parsed = new URL(raw);
    const byParam = parsed.searchParams.get("invite") ?? parsed.searchParams.get("code");
    if (byParam) return decodeInviteSegment(byParam);
    const pathParts = parsed.pathname.split("/").filter(Boolean);
    return decodeInviteSegment(pathParts.at(-1) ?? "");
  } catch {
    return decodeInviteSegment(
      raw
      .replace(/^invite:/i, "")
      .split("/")
      .filter(Boolean)
      .at(-1)
      ?.trim() ?? "",
    );
  }
}

function getNodePalette(seed: string) {
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash << 5) - hash + seed.charCodeAt(index);
    hash |= 0;
  }
  const hue = Math.abs(hash) % 360;
  return {
    start: `hsla(${hue}, 70%, 54%, 0.95)`,
    end: `hsla(${(hue + 38) % 360}, 78%, 48%, 0.92)`,
    glow: `hsla(${hue}, 75%, 55%, 0.22)`,
  };
}

function getLevelScoreFromProfile(profile: UserProfileType): number | null {
  if (!CLUB_ON_SITE_BOOKING) {
    const level = profile.level;
    return level?.source === "CUP_CANONICAL" && level.status === "RATED"
      && typeof level.ratingNumeric === "number" && level.ratingNumeric >= 1 && level.ratingNumeric <= 7
      ? level.ratingNumeric : null;
  }
  const numeric = parseNumericLevel(getCustomFieldValue(profile, CUSTOM_FIELD_IDS.lkPadelLevelNumeric));
  if (numeric !== null) {
    return clamp(1.5, numeric, 6);
  }

  const labelRaw = getCustomFieldValue(profile, CUSTOM_FIELD_IDS.lkPadelLevel) ?? "C";
  const matchedIndex = LEVEL_OPTIONS.findIndex((item) => item === labelRaw.trim().toUpperCase());
  if (matchedIndex >= 0) {
    return matchedIndex + 1.5;
  }
  return 3.2;
}

function buildCommunityActor(profile: UserProfileType, role: CommunityRole = "MEMBER") {
  const name = `${profile.firstName || ""} ${profile.lastName || ""}`.trim() || "Игрок";
  const levelScore = getLevelScoreFromProfile(profile);

  return {
    id: profile.id || null,
    phone: profile.phone || null,
    name,
    avatar: profile.photo,
    role,
    levelScore,
    levelLabel: levelScore === null ? null : getLetterGrade(levelScore),
  };
}

function identityKey(id: string | null, phone: string | null, name: string) {
  if (id) return `id:${id}`;
  if (phone) return `phone:${phone}`;
  return `name:${name.toLowerCase()}`;
}

function isCommunityMember(
  community: CommunityRecord,
  profileId: string,
  profilePhone: string | null,
) {
  return community.members.some((member) => {
    const byId = Boolean(profileId && member.id && member.id === profileId);
    const byPhone = Boolean(profilePhone && member.phone && member.phone === profilePhone);
    return byId || byPhone;
  });
}

function isCommunityAccessible(
  community: CommunityRecord,
  profileId: string,
  profilePhone: string | null,
) {
  if (community.visibility === "OPEN") return true;
  return isCommunityMember(community, profileId, profilePhone);
}

function findCommunityMember(
  community: CommunityRecord,
  profileId: string,
  profilePhone: string | null,
) {
  return community.members.find((member) => {
    const byId = Boolean(profileId && member.id && member.id === profileId);
    const byPhone = Boolean(profilePhone && member.phone && member.phone === profilePhone);
    return byId || byPhone;
  }) ?? null;
}

function buildConnectionsFromMembers(communities: CommunityRecord[]): CommunityConnection[] {
  const connections: CommunityConnection[] = [];
  for (let leftIndex = 0; leftIndex < communities.length; leftIndex += 1) {
    const left = communities[leftIndex];
    if (!left) continue;

    const leftKeys = new Set(
      left.members.map((member) => identityKey(member.id, member.phone, member.name)),
    );

    for (let rightIndex = leftIndex + 1; rightIndex < communities.length; rightIndex += 1) {
      const right = communities[rightIndex];
      if (!right) continue;

      const overlap = right.members.reduce((count, member) => {
        const key = identityKey(member.id, member.phone, member.name);
        return count + (leftKeys.has(key) ? 1 : 0);
      }, 0);

      if (overlap > 0) {
        connections.push({
          left: left.id,
          right: right.id,
          overlap,
        });
      }
    }
  }
  return connections;
}

function normalizeRankingLevelLabel(value: string | null | undefined, levelScore: number) {
  if (!CLUB_ON_SITE_BOOKING) return levelScore >= 1 && levelScore <= 7 ? getLetterGrade(levelScore) : "—";
  if (Number.isFinite(levelScore)) {
    return getLetterGrade(clamp(1, levelScore, 6));
  }
  const normalized = String(value || "").trim().toUpperCase();
  return LEVEL_OPTIONS.includes(normalized as CommunityLevelFilter)
    ? normalized
    : getLetterGrade(levelScore);
}

interface CommunityRankingStatsRow extends CommunityRankingRowModel {
  rank: number;
  id: string | null;
  phone: string | null;
  name: string;
  avatar: string | null;
  role: string;
  currentLevel: number;
  levelLabel: string;
  matchesPlayed: number;
  matchesWon: number;
  matchesLost: number;
  setsWon: number;
  setsLost: number;
  gamesWon: number;
  gamesLost: number;
  gamesDiff: number;
  ratingDeltaSum: number;
  lastRatingDelta: number | null;
  lastRatingChangedAt: string | null;
  gamesRawScore: number;
  gamesReliabilityFactor: number;
  gamesScore: number;
  gamesNormalized: number;
  activityScore: number;
  visitsAttended: number;
  tournamentsPlayed: number;
  tournamentMatchesWon: number;
  tournamentPointsScored: number;
  tournamentPointsDiff: number;
  bestPlace: number | null;
  averagePlace: number | null;
  tournamentRawScore: number;
  tournamentReliabilityFactor: number;
  tournamentScore: number;
  tournamentNormalized: number;
  overallScore: number;
  lastActivityAt: string | null;
}

interface CommunityRankingData {
  rows: CommunityRankingStatsRow[];
  confirmedGamesCount: number;
}

type CommunityRankingCacheKey = `${CommunityRatingPeriod}:${CommunityRankingTypeId}:${number | "all"}`;

function buildCommunityRankingCacheKey(
  period: CommunityRatingPeriod,
  type: CommunityRankingTypeId,
  monthStartTs: number,
): CommunityRankingCacheKey {
  return `${period}:${type}:${period === "month" ? monthStartTs : "all"}`;
}

function buildCommunityRankingDataFromBackend(
  community: Pick<CommunityRecord, "members">,
  ranking: CommunityRankingResponse,
): CommunityRankingData {
  const membersById = new Map<string, CommunityMember>();
  const membersByName = new Map<string, CommunityMember>();
  community.members.forEach((member) => {
    if (member.id) {
      membersById.set(member.id, member);
    }
    const normalizedName = member.name.trim().toLowerCase();
    if (normalizedName && !membersByName.has(normalizedName)) {
      membersByName.set(normalizedName, member);
    }
  });

  const rows = (ranking.items ?? [])
    .map((item, index) => {
      const normalizedName = item.playerName.trim().toLowerCase();
      const member =
        (item.playerId ? membersById.get(item.playerId) ?? null : null)
        ?? (normalizedName ? membersByName.get(normalizedName) ?? null : null);
      const currentLevel = Number.isFinite(item.currentLevel)
        ? item.currentLevel
        : (member?.levelScore ?? 0);
      const inferredGamesLost = Number.isFinite(item.gamesWonCount) && Number.isFinite(item.gamesDiff)
        ? Math.max(0, Math.round(item.gamesWonCount - item.gamesDiff))
        : 0;

      return {
        rank: Number.isFinite(item.rank) && item.rank > 0 ? Math.floor(item.rank) : (index + 1),
        id: item.playerId ?? member?.id ?? null,
        phone: member?.phone ?? null,
        name: item.playerName || member?.name || "Игрок",
        avatar: item.avatarUrl ?? member?.avatar ?? null,
        role: member?.role ?? "MEMBER",
        currentLevel,
        levelLabel: normalizeRankingLevelLabel(member?.levelLabel, currentLevel),
        matchesPlayed: Math.max(0, Math.floor(item.gamesPlayed || 0)),
        matchesWon: Math.max(0, Math.floor(item.gamesWon || 0)),
        matchesLost: Math.max(0, Math.floor(item.gamesLost || 0)),
        setsWon: Math.max(0, Math.floor(item.setsWon || 0)),
        setsLost: 0,
        gamesWon: Math.max(0, Math.floor(item.gamesWonCount || 0)),
        gamesLost: inferredGamesLost,
        gamesDiff: roundRankingDelta(item.gamesDiff || 0),
        ratingDeltaSum: roundRankingDelta(item.levelDelta || 0),
        lastRatingDelta: item.lastRatingDelta != null && Number.isFinite(item.lastRatingDelta)
          ? roundRankingDelta(item.lastRatingDelta)
          : null,
        lastRatingChangedAt: item.lastRatingChangedAt || null,
        gamesRawScore: roundRankingDelta(item.gamesRawScore || 0),
        gamesReliabilityFactor: roundRankingDelta(item.gamesReliabilityFactor || 0),
        gamesScore: roundRankingDelta(item.gamesScore || 0),
        gamesNormalized: roundRankingDelta(item.gamesNormalized || 0),
        activityScore: roundRankingDelta(item.activityScore || 0),
        visitsAttended: Math.max(0, Math.floor(item.visitsAttended || 0)),
        gameResults: item.gameResults,
        monthlyPoints: item.monthlyPoints,
        tournamentsPlayed: Math.max(0, Math.floor(item.tournamentsPlayed || 0)),
        tournamentMatchesWon: Math.max(0, Math.floor(item.tournamentMatchesWon || 0)),
        tournamentPointsScored: roundRankingDelta(item.tournamentPointsScored || 0),
        tournamentPointsDiff: roundRankingDelta(item.tournamentPointsDiff || 0),
        bestPlace: item.bestPlace != null && Number.isFinite(item.bestPlace) ? item.bestPlace : null,
        averagePlace: item.averagePlace != null && Number.isFinite(item.averagePlace) ? item.averagePlace : null,
        tournamentRawScore: roundRankingDelta(item.tournamentRawScore || 0),
        tournamentReliabilityFactor: roundRankingDelta(item.tournamentReliabilityFactor || 0),
        tournamentScore: roundRankingDelta(item.tournamentScore || 0),
        tournamentNormalized: roundRankingDelta(item.tournamentNormalized || 0),
        overallScore: roundRankingDelta(item.overallScore || 0),
        lastActivityAt: item.lastActivityAt || null,
      } satisfies CommunityRankingStatsRow;
    })
    .sort((left, right) => left.rank - right.rank);

  const inferredGamesCount = rows.reduce(
    (maxValue, row) => Math.max(maxValue, row.matchesPlayed),
    0,
  );

  return {
    rows,
    confirmedGamesCount: ranking.confirmedGamesCount ?? inferredGamesCount,
  };
}

function buildLeagueRankingData(
  community: Pick<CommunityRecord, "members">,
  ranking: CommunityRankingResponse,
  tournaments: CommunityRankingResponse["items"],
  tab: CommunityRankingTypeId,
): CommunityRankingData {
  const mapRows = (items: CommunityRankingResponse["items"]) =>
    buildCommunityRankingDataFromBackend(community, { ...ranking, items, rows: items });
  const games = ranking.leagueGames ?? ranking.items;
  const gameData = mapRows(games.filter(row => row.playerId && row.gamesPlayed > 0));
  const leagueData = mapRows(tournaments.filter(row => row.playerId));
  return {
    rows: leagueStandings(leagueData.rows, gameData.rows, tab),
    confirmedGamesCount: gameData.confirmedGamesCount,
  };
}

function roundRankingDelta(value: number) {
  return Math.round(value * 1000) / 1000;
}

function upsertCommunity(
  communities: CommunityRecord[],
  nextCommunity: CommunityRecord,
  preferredIds: string[],
) {
  const filtered = communities.filter((community) => community.id !== nextCommunity.id);
  return sortCommunitiesByPreference([nextCommunity, ...filtered], preferredIds);
}

function prependPost(posts: CommunityPost[], nextPost: CommunityPost) {
  const visiblePosts = posts.filter((post) => isVisibleCommunityPostKind(post.kind));
  if (!isVisibleCommunityPostKind(nextPost.kind)) {
    return visiblePosts.sort((left, right) => right.createdTs - left.createdTs);
  }

  return [nextPost, ...visiblePosts.filter((post) => post.id !== nextPost.id)].sort(
    (left, right) => right.createdTs - left.createdTs,
  );
}

function mergeCommunityPosts(posts: CommunityPost[]) {
  const byId = new Map<string, CommunityPost>();
  posts.forEach((post) => {
    if (!post.id || !isVisibleCommunityPostKind(post.kind)) return;
    byId.set(post.id, post);
  });
  return Array.from(byId.values()).sort((left, right) => right.createdTs - left.createdTs);
}

function applyInitialFeedEntryLimits(entries: FeedEntry[]) {
  const counters = {
    games: 0,
    tournaments: 0,
    news: 0,
  };

  return entries.filter((entry) => {
    if (entry.item.type === "game") {
      if (counters.games >= COMMUNITY_FEED_INITIAL_GAME_LIMIT) return false;
      counters.games += 1;
      return true;
    }
    if (entry.item.type === "tournament") {
      if (counters.tournaments >= COMMUNITY_FEED_INITIAL_TOURNAMENT_LIMIT) return false;
      counters.tournaments += 1;
      return true;
    }
    if (entry.item.type === "news") {
      if (counters.news >= COMMUNITY_FEED_INITIAL_NEWS_LIMIT) return false;
      counters.news += 1;
      return true;
    }
    return true;
  });
}

function parseRecordTimestamp(value: string | null | undefined) {
  const parsed = Date.parse(String(value || "").trim());
  return Number.isFinite(parsed) ? parsed : null;
}

function withCommunityVisibleFeedActivity(
  community: CommunityRecord,
  activityTs: number,
  activityAt?: string | null,
) {
  if (!Number.isFinite(activityTs) || activityTs <= 0) {
    return community;
  }

  const currentTs = getCommunityVisibleFeedActivityTs(community);
  if (currentTs !== null && currentTs >= activityTs) {
    return community;
  }

  return {
    ...community,
    lastVisibleFeedActivityAt: (activityAt || "").trim() || new Date(activityTs).toISOString(),
    lastVisibleFeedActivityTs: activityTs,
  };
}

function getGameCommunityFeedActivityTs(game: PadelGameRecord) {
  return [
    parseRecordTimestamp(game.updatedAt),
    parseRecordTimestamp(game.createdAt),
  ].reduce<number | null>((latest, value) => {
    if (value === null) return latest;
    if (latest === null) return value;
    return Math.max(latest, value);
  }, null);
}

function hasCommunityGamePost(
  posts: CommunityPost[],
  gameId: string,
  expectedPostId: string | null,
) {
  return posts.some((post) => (
    (expectedPostId ? post.id === expectedPostId : false)
    || (post.kind === "GAME" && (post.relatedGameId?.trim() || "") === gameId)
  ));
}

function mapCommunityReactionToNewsReaction(reaction: CommunityPostReaction | null | undefined): NewsReaction {
  if (reaction === "LIKE") return "like";
  if (reaction === "DISLIKE") return "dislike";
  return null;
}

function mapNewsReactionToCommunityReaction(reaction: NewsReaction): CommunityPostReaction | null {
  if (reaction === "like") return "LIKE";
  if (reaction === "dislike") return "DISLIKE";
  return null;
}

function updateCommunityPostById(
  posts: CommunityPost[],
  postId: string,
  updater: (post: CommunityPost) => CommunityPost,
) {
  return posts.map((post) => (post.id === postId ? updater(post) : post));
}

function applyCommunityThreadToPost(post: CommunityPost, thread: CommunityPostThread): CommunityPost {
  return {
    ...post,
    likesCount: thread.likesCount,
    dislikesCount: thread.dislikesCount,
    commentsCount: thread.commentsCount,
    viewerReaction: thread.viewerReaction,
  };
}

function applyCommunityReactionToPost(post: CommunityPost, reaction: NewsReaction): CommunityPost {
  const previousReaction = mapCommunityReactionToNewsReaction(post.viewerReaction);
  return {
    ...post,
    likesCount: Math.max(
      0,
      (post.likesCount ?? 0)
        - (previousReaction === "like" ? 1 : 0)
        + (reaction === "like" ? 1 : 0),
    ),
    dislikesCount: Math.max(
      0,
      (post.dislikesCount ?? 0)
        - (previousReaction === "dislike" ? 1 : 0)
        + (reaction === "dislike" ? 1 : 0),
    ),
    viewerReaction: mapNewsReactionToCommunityReaction(reaction),
  };
}

function incrementCommunityPostComments(post: CommunityPost): CommunityPost {
  return {
    ...post,
    commentsCount: (post.commentsCount ?? 0) + 1,
  };
}

function getCommunityChatMessageStableKey(message: CommunityChatMessage) {
  return message.id || [
    message.communityId,
    message.createdTs,
    message.authorId ?? message.authorPhone ?? message.authorName,
    message.text,
  ].join(":");
}

function getCommunityChatMessageTimestamp(message: Pick<CommunityChatMessage, "createdAt" | "createdTs">) {
  if (Number.isFinite(message.createdTs) && message.createdTs > 0) {
    return message.createdTs;
  }

  const parsed = Date.parse(message.createdAt);
  return Number.isFinite(parsed) ? parsed : 0;
}

function mergeCommunityChatMessages(
  current: CommunityChatMessage[],
  incoming: CommunityChatMessage[],
) {
  const byId = new Map<string, CommunityChatMessage>();
  [...current, ...incoming].forEach((message) => {
    byId.set(getCommunityChatMessageStableKey(message), message);
  });
  return Array.from(byId.values()).sort(
    (left, right) => getCommunityChatMessageTimestamp(left) - getCommunityChatMessageTimestamp(right),
  );
}

function isChatNearBottom(node: HTMLDivElement, threshold = 72) {
  return node.scrollHeight - node.scrollTop - node.clientHeight <= threshold;
}

function buildGameBody(game: PadelGameRecord) {
  const date = game.booking?.date
    ? new Date(`${game.booking.date}T00:00:00`).toLocaleDateString("ru-RU", {
        day: "2-digit",
        month: "long",
      })
    : "ближайшая дата";
  const timeFrom = game.booking?.timeFrom ?? "—:—";
  const timeTo = game.booking?.timeTo ?? "—:—";
  const location = [game.booking?.studioName, game.booking?.roomName].filter(Boolean).join(", ");

  return [date, `${timeFrom} - ${timeTo}`, location].filter(Boolean).join(" • ");
}

function buildGamePreviewLabel(game: PadelGameRecord) {
  return [game.booking?.studioName, game.booking?.roomName].filter(Boolean).join(" • ") || "Матч сообщества";
}

function formatGameOption(game: PadelGameRecord) {
  const date = game.booking?.date
    ? new Date(`${game.booking.date}T00:00:00`).toLocaleDateString("ru-RU", {
        day: "2-digit",
        month: "short",
      })
    : "Без даты";
  const timeFrom = game.booking?.timeFrom ?? "—:—";
  const court = [game.booking?.studioName, game.booking?.roomName].filter(Boolean).join(", ");
  return [date, timeFrom, court].filter(Boolean).join(" • ");
}

function formatCommunityApiDate(value: Date) {
  const year = value.getFullYear();
  const month = String(value.getMonth() + 1).padStart(2, "0");
  const day = String(value.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function addDays(value: Date, amount: number) {
  const next = new Date(value);
  next.setDate(next.getDate() + amount);
  return next;
}

function formatExerciseTime(value?: string | null) {
  return value ? value.slice(11, 16) : "—:—";
}

function isTournamentExercise(exercise: Exercise) {
  return isTournamentExerciseCategory(exercise);
}

function getExerciseTimestamp(value?: string | null) {
  if (!value) return Number.NaN;
  return new Date(value).getTime();
}

function isAvailableTournamentExercise(exercise: Exercise) {
  if (!isTournamentExercise(exercise)) return false;

  const currentDayKey = formatCommunityApiDate(new Date());
  const exerciseDayTs = getExerciseTimestamp(exercise.timeFrom || exercise.timeTo);
  if (Number.isFinite(exerciseDayTs) && formatCommunityApiDate(new Date(exerciseDayTs)) === currentDayKey) {
    return true;
  }

  const endTs = getExerciseTimestamp(exercise.timeTo || exercise.timeFrom);
  if (!Number.isFinite(endTs)) return true;
  return endTs >= Date.now() - COMMUNITY_TOURNAMENT_RECENT_GRACE_MS;
}

function extractTournamentBookings(data: unknown): ExerciseBooking[] {
  return Array.isArray(data)
    ? data
    : Array.isArray((data as { payload?: ExerciseBooking[] } | null | undefined)?.payload)
      ? (data as { payload: ExerciseBooking[] }).payload
      : Array.isArray((data as { content?: ExerciseBooking[] } | null | undefined)?.content)
        ? (data as { content: ExerciseBooking[] }).content
        : [];
}

function isTournamentTrainer(exercise: Exercise, currentUserId: string | null) {
  if (!currentUserId) return false;
  return (exercise.trainers ?? []).some((trainer) => (trainer.id || "").trim() === currentUserId);
}

function buildTournamentTitle(exercise: Exercise) {
  return exercise.direction?.name || exercise.type?.name || "Турнир";
}

function buildTournamentPreviewLabel(option: FeedTournamentOption) {
  const location = [option.tournament.studio?.name, option.tournament.room?.name]
    .filter(Boolean)
    .join(" • ");
  return location || "Турнир сообщества";
}

function buildTournamentBody(option: FeedTournamentOption) {
  const tournament = option.tournament;
  const date = tournament.timeFrom
    ? new Date(tournament.timeFrom).toLocaleDateString("ru-RU", {
        day: "2-digit",
        month: "long",
      })
    : "ближайшая дата";
  const timeLabel = [formatExerciseTime(tournament.timeFrom), formatExerciseTime(tournament.timeTo)].join(" - ");
  const location = [tournament.studio?.name, tournament.room?.name].filter(Boolean).join(", ");
  const activeParticipants = option.participants.filter((participant) => !participant.isCancelled);
  const participantsCount = Math.max(activeParticipants.length, tournament.clientsCount || 0);
  const maxParticipants = tournament.maxClientsCount > 0 ? tournament.maxClientsCount : null;
  const participantsLabel = maxParticipants
    ? `${participantsCount}/${maxParticipants} участников`
    : `${participantsCount} участников`;

  return [date, timeLabel, location, participantsLabel].filter(Boolean).join(" • ");
}

function resolveCommunityTournamentLinkId(tournament: Exercise) {
  return resolveTournamentSignupExerciseId(tournament)
    || (typeof tournament.id === "string" && tournament.id.trim() ? tournament.id.trim() : null);
}

function buildTournamentPostDetails(option: FeedTournamentOption) {
  const tournament = option.tournament;
  const tournamentLinkId = resolveCommunityTournamentLinkId(tournament) || tournament.id;
  const activeParticipants = option.participants.filter((participant) => !participant.isCancelled);
  const participantsCount = Math.max(activeParticipants.length, tournament.clientsCount || 0);
  const maxParticipants = tournament.maxClientsCount > 0 ? tournament.maxClientsCount : null;
  const trainer = tournament.trainers?.[0] ?? null;
  const trainerName = trainer
    ? [trainer.firstName, trainer.lastName].filter(Boolean).join(" ").trim() || null
    : null;

  return {
    tournamentId: tournamentLinkId,
    directionId: tournament.direction?.id ?? null,
    studioId: tournament.studio?.id ?? null,
    publicTournament: {
      tournamentId: tournamentLinkId,
      exerciseId: tournamentLinkId,
      direction: tournament.direction
        ? { id: tournament.direction.id, name: tournament.direction.name ?? null }
        : null,
      studio: tournament.studio
        ? { id: tournament.studio.id, name: tournament.studio.name ?? null }
        : null,
      name: buildTournamentTitle(tournament),
      startsAt: tournament.timeFrom,
      endsAt: tournament.timeTo,
      studioName: tournament.studio?.name ?? null,
      roomName: tournament.room?.name ?? null,
      participantsCount,
      maxParticipants,
      maxClientsCount: maxParticipants,
      trainerName,
      trainerAvatarUrl: trainer?.photo ?? null,
    },
  };
}

function formatTournamentOption(option: FeedTournamentOption) {
  const tournament = option.tournament;
  const date = tournament.timeFrom
    ? new Date(tournament.timeFrom).toLocaleDateString("ru-RU", {
        day: "2-digit",
        month: "short",
      })
    : "Без даты";
  const location = [tournament.studio?.name, tournament.room?.name].filter(Boolean).join(", ");
  const relationLabel = option.relation === "trainer" ? "исполнитель" : "участник";

  return [
    date,
    formatExerciseTime(tournament.timeFrom),
    buildTournamentTitle(tournament),
    location,
    relationLabel,
  ].filter(Boolean).join(" • ");
}

function getGameTimestamp(game: PadelGameRecord, type: "start" | "end" = "start"): number {
  const date = game.booking?.date;
  const rawTime =
    type === "end"
      ? (game.booking?.timeTo ?? game.booking?.timeFrom)
      : (game.booking?.timeFrom ?? game.booking?.timeTo);

  if (rawTime) {
    const directParsed = new Date(rawTime).getTime();
    if (Number.isFinite(directParsed)) return directParsed;
  }

  if (!date || !rawTime) return Number.POSITIVE_INFINITY;

  const normalizedTime = /^\d{2}:\d{2}$/.test(rawTime) ? `${rawTime}:00` : rawTime;
  const parsed = new Date(`${date}T${normalizedTime}`).getTime();
  return Number.isFinite(parsed) ? parsed : Number.POSITIVE_INFINITY;
}

function isCancelledGameRecord(game: PadelGameRecord): boolean {
  return String(game.status || "").toUpperCase().includes("CANCEL");
}

function hasCompletedMatchResult(game: PadelGameRecord): boolean {
  const metadata = game.metadata;
  if (metadata && typeof metadata === "object" && !Array.isArray(metadata)) {
    const matchResult = (metadata as Record<string, unknown>).matchResult;
    if (matchResult && typeof matchResult === "object" && !Array.isArray(matchResult)) {
      const status = String((matchResult as Record<string, unknown>).status || "").trim().toUpperCase();
      if (status.includes("CONFIRM") || status.includes("COMPLET")) return true;
      if ((matchResult as Record<string, unknown>).confirmedAt) return true;
    }
  }

  const topLevelStatus = String(game.resultLifecycleState ?? game.resultStatus ?? "").trim().toUpperCase();
  return topLevelStatus.includes("CONFIRM") || topLevelStatus.includes("COMPLET");
}

function isUpcomingGameRecord(game: PadelGameRecord): boolean {
  if (isCancelledGameRecord(game)) return false;

  const endTs = getGameTimestamp(game, "end");
  if (!Number.isFinite(endTs)) return !hasCompletedMatchResult(game);

  return endTs >= Date.now();
}

async function readFileAsDataUrl(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(new Error("Не удалось прочитать файл"));
    reader.readAsDataURL(file);
  });
}

function getFileExtension(name: string) {
  const match = /\.([a-z0-9]+)$/i.exec(name);
  return (match?.[1] || "").toLowerCase();
}

function isUnsupportedCommunityLogoFile(file: File) {
  const mimeType = String(file.type || "").toLowerCase();
  if (mimeType && COMMUNITY_LOGO_UNSUPPORTED_MIME_TYPES.has(mimeType)) return true;
  return COMMUNITY_LOGO_UNSUPPORTED_EXTENSIONS.has(getFileExtension(file.name || ""));
}

function getDataUrlApproximateSize(dataUrl: string) {
  const commaIndex = dataUrl.indexOf(",");
  const base64Body = commaIndex >= 0 ? dataUrl.slice(commaIndex + 1) : dataUrl;
  const padding = base64Body.endsWith("==") ? 2 : base64Body.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((base64Body.length * 3) / 4) - padding);
}

async function loadImageElement(src: string) {
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("Не удалось загрузить изображение"));
    image.src = src;
  });
}

function buildCoverImageStyle(
  naturalWidth: number,
  naturalHeight: number,
  frameWidth: number,
  frameHeight: number,
  zoom: number,
  focalX: number,
  focalY: number,
) {
  const safeZoom = Math.max(1, zoom);
  const baseScale = Math.max(frameWidth / naturalWidth, frameHeight / naturalHeight);
  const drawWidth = naturalWidth * baseScale * safeZoom;
  const drawHeight = naturalHeight * baseScale * safeZoom;
  const left = (frameWidth - drawWidth) * (focalX / 100);
  const top = (frameHeight - drawHeight) * (focalY / 100);

  return {
    width: drawWidth,
    height: drawHeight,
    left,
    top,
  };
}

async function optimizeCommunityLogo(file: File) {
  if (isUnsupportedCommunityLogoFile(file)) {
    throw new Error("Формат HEIC/HEIF пока не поддерживается. Сохрани фото как JPG, PNG или WEBP.");
  }

  if (!file.type.startsWith("image/")) {
    throw new Error("Можно загрузить только изображение.");
  }

  const source = await readFileAsDataUrl(file);
  let image: HTMLImageElement;
  try {
    image = await loadImageElement(source);
  } catch {
    throw new Error("Не удалось открыть изображение. Попробуй JPG, PNG или WEBP.");
  }
  const naturalWidth = image.naturalWidth || image.width;
  const naturalHeight = image.naturalHeight || image.height;

  if (!naturalWidth || !naturalHeight) {
    throw new Error("Не удалось подготовить изображение.");
  }

  const scale = Math.min(1, COMMUNITY_LOGO_MAX_DIMENSION / Math.max(naturalWidth, naturalHeight));
  const outputWidth = Math.max(1, Math.round(naturalWidth * scale));
  const outputHeight = Math.max(1, Math.round(naturalHeight * scale));

  const canvas = document.createElement("canvas");
  const renderVariant = (targetWidth: number, targetHeight: number, maxBytes: number) => {
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Не удалось подготовить изображение.");
    }

    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, targetWidth, targetHeight);
    ctx.drawImage(image, 0, 0, targetWidth, targetHeight);

    let quality = COMMUNITY_LOGO_INITIAL_QUALITY;
    let result = canvas.toDataURL("image/jpeg", quality);

    while (getDataUrlApproximateSize(result) > maxBytes && quality > COMMUNITY_LOGO_MIN_QUALITY) {
      quality = Math.max(COMMUNITY_LOGO_MIN_QUALITY, Number((quality - COMMUNITY_LOGO_QUALITY_STEP).toFixed(2)));
      result = canvas.toDataURL("image/jpeg", quality);
    }

    if (getDataUrlApproximateSize(result) > maxBytes) {
      throw new Error("Логотип слишком тяжёлый. Выбери изображение поменьше.");
    }

    return result;
  };

  const originalDataUrl = renderVariant(outputWidth, outputHeight, COMMUNITY_LOGO_MAX_BYTES);
  const thumbScale = Math.min(1, 160 / Math.max(naturalWidth, naturalHeight));
  const thumbWidth = Math.max(1, Math.round(naturalWidth * thumbScale));
  const thumbHeight = Math.max(1, Math.round(naturalHeight * thumbScale));
  const thumbDataUrl = renderVariant(thumbWidth, thumbHeight, 48 * 1024);

  return {
    originalDataUrl,
    thumbDataUrl,
  };
}

async function renderFeedNewsImage(
  source: string,
  crop: FeedImageEditorState,
  frameWidth = COMMUNITY_NEWS_IMAGE_FRAME.width,
  frameHeight = COMMUNITY_NEWS_IMAGE_FRAME.height,
) {
  const image = await loadImageElement(source);
  const outputScale = 3;
  const outputWidth = frameWidth * outputScale;
  const outputHeight = frameHeight * outputScale;
  const canvas = document.createElement("canvas");
  canvas.width = outputWidth;
  canvas.height = outputHeight;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("Не удалось подготовить изображение");
  }

  const coverStyle = buildCoverImageStyle(
    image.naturalWidth || image.width,
    image.naturalHeight || image.height,
    outputWidth,
    outputHeight,
    crop.zoom,
    crop.focalX,
    crop.focalY,
  );

  ctx.drawImage(image, coverStyle.left, coverStyle.top, coverStyle.width, coverStyle.height);
  return canvas.toDataURL("image/jpeg", 0.92);
}

function isCoarsePointerDevice() {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }

  return window.matchMedia("(pointer: coarse)").matches;
}

function navigateToInviteCabinet(urlValue: string | null | undefined) {
  if (typeof window === "undefined") return false;

  const rawTarget = (urlValue || "").trim();
  const target = rawTarget ? appendCurrentAuthModeToNavigableUrl(rawTarget).toString() : "";
  if (!target) return false;

  try {
    if (window.top && window.top !== window) {
      window.top.location.href = target;
      return true;
    }
  } catch {
    // Fallback to same-window navigation.
  }

  try {
    window.location.assign(target);
    return true;
  } catch {
    // Fallback to an anchor click below.
  }

  try {
    const anchor = document.createElement("a");
    anchor.href = target;
    anchor.target = "_self";
    anchor.rel = "noopener noreferrer";
    anchor.style.display = "none";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    return true;
  } catch {
    return false;
  }
}

export function CommunitiesSection({
  profile,
  createdGames,
  activeBookingExerciseIds = [],
  onOpenGames,
  onOpenTournaments,
  onOpenLevelsInfo,
  onOpenHome,
  onOpenProfile,
  initialInviteCode,
  initialInviteLink,
  inviteEntryCabinetUrl,
}: CommunitiesSectionProps) {
  const profileId = profile.id || "current-user";
  const profilePhone = normalizePhone(profile.phone);
  const currentMember = useMemo(() => buildCommunityActor(profile), [profile]);
  const activeBookingExerciseIdSet = useMemo(
    () => new Set(activeBookingExerciseIds.map((exerciseId) => exerciseId.trim()).filter(Boolean)),
    [activeBookingExerciseIds],
  );
  const redirectToInviteCabinet = useCallback(
    () => navigateToInviteCabinet(inviteEntryCabinetUrl),
    [inviteEntryCabinetUrl],
  );

  const [communities, setCommunities] = useState<CommunityRecord[]>([]);
  const [communityOrderIds, setCommunityOrderIds] = useState<string[]>(() => loadCommunityOrderIds(profile.id || "current-user"));
  const [communityLastSeenById, setCommunityLastSeenById] = useState<Record<string, number>>(() =>
    loadCommunityLastSeenById(profile.id || "current-user"),
  );
  const [communityChatLastReadById, setCommunityChatLastReadById] = useState<Record<string, number>>(() =>
    loadCommunityChatLastReadById(profile.id || "current-user"),
  );
  const [communityLogoFallbackById, setCommunityLogoFallbackById] = useState<Record<string, CommunityLogoFallbackState>>({});
  const [connections, setConnections] = useState<CommunityConnection[]>([]);
  const [communitiesError, setCommunitiesError] = useState<string | null>(null);

  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [isInviteOpen, setIsInviteOpen] = useState(false);
  const [selectedCommunityId, setSelectedCommunityId] = useState<string | null>(null);
  const [focusedCommunityId, setFocusedCommunityId] = useState<string | null>(null);

  const [inviteValue, setInviteValue] = useState("");
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [inviteSubmitting, setInviteSubmitting] = useState(false);
  const initialInviteHandledRef = useRef<string | null>(null);

  const [accessMessage, setAccessMessage] = useState<string | null>(null);
  const [isCommunityActionsOpen, setIsCommunityActionsOpen] = useState(false);
  const [isCommunityLeaveConfirmOpen, setIsCommunityLeaveConfirmOpen] = useState(false);
  const [isCommunityReportOpen, setIsCommunityReportOpen] = useState(false);
  const [communityActionError, setCommunityActionError] = useState<string | null>(null);
  const [communityReportText, setCommunityReportText] = useState("");
  const [communityReportError, setCommunityReportError] = useState<string | null>(null);
  const [communityReportSubmitting, setCommunityReportSubmitting] = useState(false);
  const [communityLeaveSubmitting, setCommunityLeaveSubmitting] = useState(false);

  const [formState, setFormState] = useState<CommunityFormState>(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [creatingCommunity, setCreatingCommunity] = useState(false);
  const [editFormState, setEditFormState] = useState<CommunityFormState>(EMPTY_FORM);
  const [editFormError, setEditFormError] = useState<string | null>(null);
  const [editingCommunity, setEditingCommunity] = useState(false);
  const [editSubmitting, setEditSubmitting] = useState(false);
  const [memberActionError, setMemberActionError] = useState<string | null>(null);
  const [managingMemberKey, setManagingMemberKey] = useState<string | null>(null);

  const [feedByCommunityId, setFeedByCommunityId] = useState<Record<string, CommunityPost[]>>({});
  const [feedNextBeforeTsByCommunityId, setFeedNextBeforeTsByCommunityId] = useState<Record<string, number | null>>({});
  const [feedHasMoreByCommunityId, setFeedHasMoreByCommunityId] = useState<Record<string, boolean>>({});
  const [feedInitialLimitLiftedByCommunityId, setFeedInitialLimitLiftedByCommunityId] = useState<Record<string, boolean>>({});
  const [feedGameRecordById, setFeedGameRecordById] = useState<Record<string, PadelGameRecord>>({});
  const [feedTournamentStatsById, setFeedTournamentStatsById] = useState<Record<string, TournamentStats>>({});
  const [chatByCommunityId, setChatByCommunityId] = useState<Record<string, CommunityChatMessage[]>>({});
  const [chatNextBeforeTsByCommunityId, setChatNextBeforeTsByCommunityId] = useState<Record<string, number | null>>({});
  const [chatHasMoreByCommunityId, setChatHasMoreByCommunityId] = useState<Record<string, boolean>>({});
  const [chatLoadedByCommunityId, setChatLoadedByCommunityId] = useState<Record<string, boolean>>({});
  const [detailLoadedByCommunityId, setDetailLoadedByCommunityId] = useState<Record<string, boolean>>({});
  const [detailLoadingId, setDetailLoadingId] = useState<string | null>(null);
  const [feedLoadingMoreId, setFeedLoadingMoreId] = useState<string | null>(null);
  const [chatLoadingId, setChatLoadingId] = useState<string | null>(null);
  const [chatLoadingMoreId, setChatLoadingMoreId] = useState<string | null>(null);
  const [chatSendingId, setChatSendingId] = useState<string | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [rankingRefreshLoadingId, setRankingRefreshLoadingId] = useState<string | null>(null);
  const [rankingRefreshError, setRankingRefreshError] = useState<string | null>(null);
  const [eventJoin, setEventJoin] = useState<{community?: CommunityRecord; inviteCode?: string; inviteLink?: string; notice?: EventNotice} | null>(null);
  const [joiningCommunityId, setJoiningCommunityId] = useState<string | null>(null);
  const [activeCommunityTab, setActiveCommunityTab] = useState<CommunityDetailTab>("RANKING");
  const [rankingTypeOverride, setRankingTypeOverride] = useState<{
    communityId: string;
    league: boolean;
    type: CommunityRankingTypeId;
  } | null>(null);
  const [leaguePeriodOverride, setLeaguePeriodOverride] = useState<{
    communityId: string;
    period: CommunityRatingPeriod;
  } | null>(null);
  const currentMonthStartTs = useCommunityRatingMonth();
  const [selectedLeagueMonth, setSelectedLeagueMonth] = useState<{ communityId: string; start: number } | null>(null);
  const [ordinaryPeriodOverride, setOrdinaryPeriodOverride] = useState<{ communityId: string; month: number; period: CommunityRatingPeriod } | null>(null);
  const [isFeedComposerOpen, setIsFeedComposerOpen] = useState(false);
  const [graphZoomOverride, setGraphZoomOverride] = useState<number | null>(null);
  const [graphViewport, setGraphViewport] = useState({ width: 0, height: 0 });
  const [chatDraft, setChatDraft] = useState("");
  const chatRequestRef = useRef(new Map<string, { requestId: string }>());
  const chatDraftRevisionRef = useRef(0);
  const [chatError, setChatError] = useState<string | null>(null);
  const [rankingByCommunityId, setRankingByCommunityId] = useState<
    Record<string, Partial<Record<CommunityRankingCacheKey, CommunityRankingResponse>>>
  >({});

  const [feedFormState, setFeedFormState] = useState<FeedFormState>(EMPTY_FEED_FORM);
  const [feedTournamentOptions, setFeedTournamentOptions] = useState<FeedTournamentOption[]>([]);
  const [feedTournamentOptionsLoading, setFeedTournamentOptionsLoading] = useState(false);
  const [feedTournamentOptionsError, setFeedTournamentOptionsError] = useState<string | null>(null);
  const [feedImageEditor, setFeedImageEditor] = useState<FeedImageEditorState>(EMPTY_FEED_IMAGE_EDITOR);
  const [feedImageNaturalSize, setFeedImageNaturalSize] = useState<{ width: number; height: number } | null>(null);
  const [isMobileTouchEditor, setIsMobileTouchEditor] = useState(() => isCoarsePointerDevice());
  const [feedFormError, setFeedFormError] = useState<string | null>(null);
  const [feedSubmitting, setFeedSubmitting] = useState(false);
  const [editingFeedPostId, setEditingFeedPostId] = useState<string | null>(null);
  const [isFocusedCommunityHintOpen, setIsFocusedCommunityHintOpen] = useState(false);
  const [expandedGraphCommunityId, setExpandedGraphCommunityId] = useState<string | null>(null);
  const storiesScrollerRef = useRef<HTMLDivElement | null>(null);
  const graphViewportRef = useRef<HTMLDivElement | null>(null);
  const newsImagePreviewRef = useRef<HTMLDivElement | null>(null);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const pinchZoomRef = useRef<{ distance: number; zoom: number } | null>(null);
  const feedImageDragRef = useRef<FeedImageDragState | null>(null);
  const feedImagePinchRef = useRef<FeedImagePinchState | null>(null);
  const chatScrollActionRef = useRef<
    | { type: "bottom"; communityId: string; behavior: ScrollBehavior }
    | { type: "preserve"; communityId: string; previousScrollHeight: number; previousScrollTop: number }
    | null
  >(null);
  const communitiesRef = useRef<CommunityRecord[]>(communities);
  const communityOrderIdsRef = useRef<string[]>(communityOrderIds);
  const loadingCommunityDetailIdsRef = useRef<Set<string>>(new Set());
  const refreshingCommunityFeedIdsRef = useRef<Set<string>>(new Set());
  const warmingGameRecordIdsRef = useRef<Set<string>>(new Set());
  const warmingTournamentStatIdsRef = useRef<Set<string>>(new Set());
  const attemptedAutopublishFeedRefreshKeysRef = useRef<Set<string>>(new Set());
  const pendingAutopublishFeedRefreshAttemptsRef = useRef<Record<string, number>>({});

  useEffect(() => {
    setCommunityOrderIds(loadCommunityOrderIds(profileId));
  }, [profileId]);

  useEffect(() => {
    setCommunityLastSeenById(loadCommunityLastSeenById(profileId));
  }, [profileId]);

  useEffect(() => {
    setCommunityChatLastReadById(loadCommunityChatLastReadById(profileId));
  }, [profileId]);

  useEffect(() => {
    communitiesRef.current = communities;
  }, [communities]);

  useEffect(() => {
    communityOrderIdsRef.current = communityOrderIds;
  }, [communityOrderIds]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    try {
      window.localStorage.setItem(
        getCommunityOrderStorageKey(profileId),
        JSON.stringify(communityOrderIds),
      );
    } catch {
      // Ignore local persistence errors in the client sandbox.
    }
  }, [communityOrderIds, profileId]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    try {
      window.localStorage.setItem(
        getCommunityLastSeenStorageKey(profileId),
        JSON.stringify(communityLastSeenById),
      );
    } catch {
      // Ignore local persistence errors in the client sandbox.
    }
  }, [communityLastSeenById, profileId]);

  useEffect(() => {
    if (typeof window === "undefined") return;

    try {
      window.localStorage.setItem(
        getCommunityChatLastReadStorageKey(profileId),
        JSON.stringify(communityChatLastReadById),
      );
    } catch {
      // Ignore local persistence errors in the client sandbox.
    }
  }, [communityChatLastReadById, profileId]);

  useEffect(() => {
    const node = graphViewportRef.current;
    if (!node || typeof ResizeObserver === "undefined") return undefined;

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      setGraphViewport({
        width: entry.contentRect.width,
        height: entry.contentRect.height,
      });
    });

    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return undefined;

    const mediaQuery = window.matchMedia("(pointer: coarse)");
    const syncPointerMode = () => setIsMobileTouchEditor(mediaQuery.matches);
    syncPointerMode();

    if (typeof mediaQuery.addEventListener === "function") {
      mediaQuery.addEventListener("change", syncPointerMode);
      return () => mediaQuery.removeEventListener("change", syncPointerMode);
    }

    mediaQuery.addListener(syncPointerMode);
    return () => mediaQuery.removeListener(syncPointerMode);
  }, []);

  useEffect(() => {
    let cancelled = false;

    const loadCommunities = async () => {
      const response = await apiFetchCommunities({
        phone: profile.phone,
        clientId: profile.id,
        view: "summary",
      });

      if (cancelled) return;

      if (response.error) {
        setCommunities([]);
        setConnections([]);
        setCommunitiesError(
          communityErrorMessage(response.error, "Не удалось загрузить сообщества из базы"),
        );
        return;
      }

      const nextCommunities = response.data?.communities ?? [];
      const nextConnections = response.data?.connections?.length
        ? response.data.connections
        : buildConnectionsFromMembers(nextCommunities);

      setCommunities(sortCommunitiesByPreference(nextCommunities, communityOrderIdsRef.current));
      setConnections(nextConnections);
      setCommunitiesError(null);

      const entryCommunityId = typeof window !== "undefined"
        ? new URLSearchParams(window.location.search).get("openCommunity")
        : null;
      const entryCommunity = nextCommunities.find((community) => community.id === entryCommunityId);
      if (entryCommunity && isCommunityAccessible(entryCommunity, profile.id || "current-user", normalizePhone(profile.phone))) {
        setSelectedCommunityId(entryCommunity.id);
        setFocusedCommunityId(entryCommunity.id);
        setExpandedGraphCommunityId(entryCommunity.id);
      }
    };

    void loadCommunities();

    return () => {
      cancelled = true;
    };
  }, [profile.id, profile.phone]);

  useEffect(() => {
    setCommunities((current) => sortCommunitiesByPreference(current, communityOrderIds));
  }, [communityOrderIds]);

  useEffect(() => {
    setCommunityOrderIds((current) => {
      const nextOrderIds = syncCommunityOrderIds(current, communities);
      return areStringListsEqual(current, nextOrderIds) ? current : nextOrderIds;
    });
  }, [communities]);

  const joinedCommunities = useMemo(() => (
    communities.filter((community) => isCommunityMember(community, profileId, profilePhone))
  ), [communities, profileId, profilePhone]);

  useEffect(() => {
    if (communities.length === 0) {
      setFocusedCommunityId(null);
      setSelectedCommunityId(null);
      setExpandedGraphCommunityId(null);
      return;
    }

    setFocusedCommunityId((current) => (
      current && communities.some((community) => community.id === current)
        ? current
        : communities[0]?.id ?? null
    ));

    setSelectedCommunityId((current) => (
      current && communities.some((community) => community.id === current)
        ? current
        : current
    ));
    setExpandedGraphCommunityId((current) => (
      current && communities.some((community) => community.id === current)
        ? current
        : null
    ));
  }, [communities]);

  useEffect(() => {
    const node = storiesScrollerRef.current;
    if (!node) return;
    node.scrollLeft = 0;
  }, [joinedCommunities]);

  useEffect(() => {
    setFeedFormState(EMPTY_FEED_FORM);
    setFeedTournamentOptions([]);
    setFeedTournamentOptionsLoading(false);
    setFeedTournamentOptionsError(null);
    setFeedFormError(null);
    setEditingFeedPostId(null);
    chatDraftRevisionRef.current += 1;
    setChatDraft("");
    setChatError(null);
    setRankingRefreshError(null);
    setEditingCommunity(false);
    setEditFormError(null);
    setMemberActionError(null);
    setManagingMemberKey(null);
    setIsCommunityActionsOpen(false);
    setIsCommunityLeaveConfirmOpen(false);
    setIsCommunityReportOpen(false);
    setCommunityActionError(null);
    setCommunityReportText("");
    setCommunityReportError(null);
    setCommunityReportSubmitting(false);
    setCommunityLeaveSubmitting(false);
    setActiveCommunityTab("RANKING");
    setRankingTypeOverride(null);
    setLeaguePeriodOverride(null);
    setIsFeedComposerOpen(false);
  }, [selectedCommunityId]);

  const selectedCommunity = communities.find((community) => community.id === selectedCommunityId) ?? null;
  const timeForFriendsLeague = isTimeForFriendsLeague(selectedCommunity);
  const leagueRankingEnabled = timeForFriendsLeague && currentMonthStartTs >= TIME_FOR_FRIENDS_LEAGUE_START_TS;
  const leaguePointsEnabled = leagueRankingEnabled && currentMonthStartTs >= POINTS_START;
  const rankingMonthStartTs = leaguePointsEnabled && selectedLeagueMonth?.communityId === selectedCommunityId
    && selectedLeagueMonth.start < currentMonthStartTs ? selectedLeagueMonth.start : currentMonthStartTs;
  const activeRankingType = rankingTypeOverride && rankingTypeOverride.communityId === selectedCommunityId
    && rankingTypeOverride.league === leagueRankingEnabled
    ? rankingTypeOverride.type
    : leagueRankingEnabled && !leaguePointsEnabled ? "tournaments" : "overall";
  const rankingSourceType = leaguePointsEnabled ? "tournaments" : activeRankingType;
  const customPeriod = ordinaryPeriodOverride?.communityId === selectedCommunityId && ordinaryPeriodOverride?.month === rankingMonthStartTs
    ? ordinaryPeriodOverride.period : null;
  const ordinaryRankingPeriod = customPeriod ?? COMMUNITY_RATING_DEFAULT_PERIOD;
  const activeRankingPeriod = leagueRankingEnabled
    ? (leaguePeriodOverride?.communityId === selectedCommunityId ? leaguePeriodOverride.period : "month")
    : ordinaryRankingPeriod;
  const pointsRequest = rankingMonthStartTs >= POINTS_START && (leaguePointsEnabled || activeRankingType === "overall" || activeRankingType === "tournaments")
    ? activeRankingPeriod === "month" ? "month" : !leagueRankingEnabled && !customPeriod ? "default" : undefined
    : undefined;
  const showOfficialLeagueTable = leaguePointsEnabled || (leagueRankingEnabled && activeRankingType === "tournaments");
  const pointsMonthStart = leaguePointsEnabled && activeRankingPeriod === "month" ? rankingMonthStartTs : undefined;
  const showGenericLeagueTable = selectedCommunity?.communityType === "LEAGUE" && !timeForFriendsLeague;

  const focusedCommunity = communities.find((community) => community.id === focusedCommunityId) ?? communities[0] ?? null;
  const isSelectedCommunityFeedLoaded = selectedCommunityId
    ? Object.prototype.hasOwnProperty.call(feedByCommunityId, selectedCommunityId)
    : false;

  const effectiveConnections = connections.length > 0 ? connections : buildConnectionsFromMembers(communities);
  const selectedCommunityMember = selectedCommunity
    ? findCommunityMember(selectedCommunity, profileId, profilePhone)
    : null;
  const canManageSelectedCommunity = selectedCommunityMember?.role === "OWNER"
    || selectedCommunityMember?.role === "ADMIN";
  const canLeaveSelectedCommunity = Boolean(selectedCommunityMember);

  useEffect(() => {
    if (activeCommunityTab === "SETTINGS" && !canManageSelectedCommunity) {
      setActiveCommunityTab("RANKING");
    }
  }, [activeCommunityTab, canManageSelectedCommunity]);

  useEffect(() => {
    if (!selectedCommunity) {
      setEditFormState(EMPTY_FORM);
      return;
    }
    setEditFormState(buildCommunityFormStateFromRecord(selectedCommunity));
  }, [selectedCommunityId, selectedCommunity]);

  useEffect(() => {
    setIsFocusedCommunityHintOpen(false);
  }, [focusedCommunityId]);

  const loadInitialCommunityFeed = useCallback(async (
    communityId: string,
    options: { forceFresh?: boolean } = {},
  ) => {
    const normalizedCommunityId = communityId.trim();
    if (!normalizedCommunityId) {
      return apiFetchCommunityFeed(communityId, {
        phone: profile.phone,
        clientId: profile.id,
        limit: COMMUNITY_FEED_PAGE_SIZE,
        forceFresh: options.forceFresh,
      });
    }

    let beforeTs: number | undefined;
    let hasMore = true;
    let nextBeforeTs: number | null = null;
    let totalFetched = 0;
    let aggregatedPosts: CommunityPost[] = [];
    let lastStatus: number | null = 200;

    for (let pageIndex = 0; hasMore && pageIndex < COMMUNITY_FEED_INITIAL_SCAN_MAX_PAGES; pageIndex += 1) {
      const response = await apiFetchCommunityFeed(normalizedCommunityId, {
        phone: profile.phone,
        clientId: profile.id,
        limit: COMMUNITY_FEED_INITIAL_BATCH_SIZE,
        beforeTs,
        forceFresh: options.forceFresh && pageIndex === 0,
      });

      lastStatus = response.status;

      if (response.error) {
        return response;
      }

      const chunkPosts = response.data?.posts ?? [];
      totalFetched += chunkPosts.length;
      aggregatedPosts = mergeCommunityPosts([...aggregatedPosts, ...chunkPosts]);

      const candidateNextBeforeTs = response.data?.nextBeforeTs ?? null;
      const canLoadMore = Boolean(
        response.data?.hasMore
        && candidateNextBeforeTs
        && candidateNextBeforeTs !== beforeTs,
      );

      nextBeforeTs = candidateNextBeforeTs;
      hasMore = canLoadMore;
      // Do not stop early on 10/6/5 quota: feed API is sorted by post creation time,
      // and nearby upcoming games can be hidden in older pages.
      // We keep the UI quota in applyInitialFeedEntryLimits, but scan up to max pages here.
      if (!canLoadMore) {
        break;
      }

      beforeTs = candidateNextBeforeTs ?? undefined;
    }

    return {
      data: {
        communityId: normalizedCommunityId,
        posts: aggregatedPosts,
        hasMore,
        nextBeforeTs,
        totalFetched,
      },
      error: null,
      status: lastStatus,
    };
  }, [profile.id, profile.phone]);

  useEffect(() => {
    if (!COMMUNITY_RATING_USE_BACKEND) {
      return;
    }

    if (activeCommunityTab !== "RANKING" || !selectedCommunity) {
      return;
    }

    if (usesJumpRanking(selectedCommunity.id)) {
      return;
    }

    if (!isCommunityAccessible(selectedCommunity, profileId, profilePhone)) {
      return;
    }

    let cancelled = false;

    const loadCommunityRating = async () => {
      const communityId = selectedCommunity.id;
      setRankingRefreshLoadingId(communityId);
      setRankingRefreshError(null);

      const response = await apiFetchCommunityRanking(communityId, {
        phone: profile.phone,
        clientId: profile.id,
        // The tournament snapshot also contains the separate game scores for the same period.
        tab: rankingSourceType,
        pointsMonthStart,
        period: activeRankingPeriod,
        points: pointsRequest,
      });

      if (cancelled) return;

      if (response.error || !response.data) {
        setRankingRefreshError(
          communityErrorMessage(response.error, "Не удалось загрузить рейтинг сообщества"),
        );
        setRankingRefreshLoadingId(null);
        return;
      }

      const resolvedPeriod = response.data.period;
      if (response.data.calculationVersion === POINTS_VERSION && pointsRequest === "default") {
        setOrdinaryPeriodOverride({ communityId, month: rankingMonthStartTs, period: "month" });
      }
      setRankingByCommunityId((current) => ({
        ...current,
        [communityId]: {
          ...(current[communityId] ?? {}),
          [buildCommunityRankingCacheKey(resolvedPeriod, rankingSourceType, rankingMonthStartTs)]: response.data,
        },
      }));
      setRankingRefreshLoadingId(null);
    };

    void loadCommunityRating();

    return () => {
      cancelled = true;
    };
  }, [
    activeCommunityTab,
    activeRankingPeriod,
    rankingSourceType,
    pointsRequest,
    pointsMonthStart,
    rankingMonthStartTs,
    profile.id,
    profile.phone,
    profileId,
    profilePhone,
    selectedCommunity,
  ]);

  useEffect(() => {
    if (!selectedCommunityId) {
      setDetailError(null);
      return;
    }

    const selectedCommunitySnapshot = communitiesRef.current.find(
      (community) => community.id === selectedCommunityId,
    ) ?? null;
    if (!selectedCommunitySnapshot) {
      return;
    }

    if (!isCommunityAccessible(selectedCommunitySnapshot, profileId, profilePhone)) {
      return;
    }

    const communityId = selectedCommunitySnapshot.id;
    const shouldLoadMembers = !selectedCommunitySnapshot.membersLoaded;
    const shouldLoadFeed = !isSelectedCommunityFeedLoaded;

    if (!shouldLoadMembers && !shouldLoadFeed) {
      return;
    }

    if (loadingCommunityDetailIdsRef.current.has(communityId)) {
      return;
    }

    let cancelled = false;

    const loadDetails = async () => {
      loadingCommunityDetailIdsRef.current.add(communityId);
      setDetailLoadingId(communityId);
      setDetailError(null);

      try {
        // Keep one in-flight loader per community id. Replacing the summary record with
        // the full community record should not cancel the feed request for the same id.
        if (shouldLoadMembers) {
          const communityResponse = await apiFetchCommunity(communityId, {
            phone: profile.phone,
            clientId: profile.id,
          });

          if (cancelled) return;

          if (communityResponse.error || !communityResponse.data) {
            setDetailError(
              communityErrorMessage(
                communityResponse.error ?? { status: 500, message: "Не удалось загрузить сообщество" },
                "Не удалось загрузить сообщество",
              ),
            );
            return;
          }

          const fullCommunity = communityResponse.data;
          setCommunities((current) => upsertCommunity(current, fullCommunity, communityOrderIdsRef.current));
        }

        if (!shouldLoadFeed) {
          return;
        }

        const feedResponse = await loadInitialCommunityFeed(communityId);

        if (cancelled) return;

        if (feedResponse.error) {
          setDetailError(
            communityErrorMessage(
              feedResponse.error,
              "Не удалось загрузить ленту сообщества",
            ),
          );
          return;
        }

        const nextFeedPosts = mergeCommunityPosts(feedResponse.data?.posts ?? []);
        setFeedByCommunityId((current) => ({
          ...current,
          [communityId]: nextFeedPosts,
        }));
        setFeedNextBeforeTsByCommunityId((current) => ({
          ...current,
          [communityId]: feedResponse.data?.nextBeforeTs ?? null,
        }));
        setFeedHasMoreByCommunityId((current) => ({
          ...current,
          [communityId]: feedResponse.data?.hasMore ?? (nextFeedPosts.length >= COMMUNITY_FEED_PAGE_SIZE),
        }));
        setFeedInitialLimitLiftedByCommunityId((current) => ({
          ...current,
          [communityId]: false,
        }));
        setDetailLoadedByCommunityId((current) => ({
          ...current,
          [communityId]: true,
        }));
      } finally {
        loadingCommunityDetailIdsRef.current.delete(communityId);
        setDetailLoadingId((current) => (current === communityId ? null : current));
      }
    };

    void loadDetails();

    return () => {
      cancelled = true;
    };
  }, [
    loadInitialCommunityFeed,
    profile.id,
    profile.phone,
    profileId,
    profilePhone,
    selectedCommunityId,
    isSelectedCommunityFeedLoaded,
  ]);

  const refreshCommunityFeedPage = useCallback(async (
    communityId: string,
    options: { forceFresh?: boolean } = {},
  ) => {
    const community = communities.find((item) => item.id === communityId) ?? null;
    if (!community) return false;
    if (!isCommunityAccessible(community, profileId, profilePhone)) return false;
    if (refreshingCommunityFeedIdsRef.current.has(communityId)) return false;

    refreshingCommunityFeedIdsRef.current.add(communityId);

    try {
      const response = await loadInitialCommunityFeed(communityId, {
        forceFresh: options.forceFresh,
      });

      if (response.error) {
        if (selectedCommunityId === communityId) {
          setDetailError(
            communityErrorMessage(
              response.error,
              "Не удалось обновить ленту сообщества",
            ),
          );
        }
        return false;
      }

      const nextFeedPosts = mergeCommunityPosts(response.data?.posts ?? []);
      setFeedByCommunityId((current) => ({
        ...current,
        [communityId]: nextFeedPosts,
      }));
      setFeedNextBeforeTsByCommunityId((current) => ({
        ...current,
        [communityId]: response.data?.nextBeforeTs ?? null,
      }));
      setFeedHasMoreByCommunityId((current) => ({
        ...current,
        [communityId]: response.data?.hasMore ?? (nextFeedPosts.length >= COMMUNITY_FEED_PAGE_SIZE),
      }));
      setDetailLoadedByCommunityId((current) => ({
        ...current,
        [communityId]: true,
      }));
      return true;
    } finally {
      refreshingCommunityFeedIdsRef.current.delete(communityId);
    }
  }, [
    communities,
    loadInitialCommunityFeed,
    profileId,
    profilePhone,
    selectedCommunityId,
  ]);

  useEffect(() => {
    const loadedCommunityIds = Object.entries(detailLoadedByCommunityId)
      .filter(([, isLoaded]) => isLoaded)
      .map(([communityId]) => communityId);

    if (loadedCommunityIds.length === 0) {
      return;
    }

    const loadedCommunityIdSet = new Set(loadedCommunityIds);
    const refreshTargets = new Set<string>();
    const nowTs = Date.now();

    createdGames.forEach((game) => {
      const gameId = game.id?.trim() || "";
      if (!gameId) return;
      if (String(game.status || "").trim().toUpperCase().includes("CANCEL")) return;

      const activityTs = getGameCommunityFeedActivityTs(game);
      if (activityTs === null || nowTs - activityTs > COMMUNITY_FEED_AUTOPUBLISH_REFRESH_WINDOW_MS) {
        return;
      }

      const autopublishState = getGameCommunityAutopublishState(game);
      if (autopublishState.selectedCommunityIds.length === 0) {
        return;
      }

      autopublishState.selectedCommunityIds.forEach((communityId) => {
        if (!loadedCommunityIdSet.has(communityId)) return;
        if (detailLoadingId === communityId || feedLoadingMoreId === communityId) return;

        const currentPosts = feedByCommunityId[communityId] ?? [];
        const expectedPostId = autopublishState.postsByCommunityId[communityId] ?? null;
        if (hasCommunityGamePost(currentPosts, gameId, expectedPostId)) {
          delete pendingAutopublishFeedRefreshAttemptsRef.current[`${communityId}:${gameId}`];
          return;
        }

        const pendingRefreshKey = `${communityId}:${gameId}`;
        if (!expectedPostId) {
          const attempts = pendingAutopublishFeedRefreshAttemptsRef.current[pendingRefreshKey] ?? 0;
          if (attempts >= 2) {
            return;
          }
          pendingAutopublishFeedRefreshAttemptsRef.current[pendingRefreshKey] = attempts + 1;
          refreshTargets.add(communityId);
          return;
        }

        delete pendingAutopublishFeedRefreshAttemptsRef.current[pendingRefreshKey];
        const refreshKey = `${communityId}:${gameId}:${expectedPostId ?? "pending"}:${activityTs}`;
        if (attemptedAutopublishFeedRefreshKeysRef.current.has(refreshKey)) {
          return;
        }

        attemptedAutopublishFeedRefreshKeysRef.current.add(refreshKey);
        refreshTargets.add(communityId);
      });
    });

    refreshTargets.forEach((communityId) => {
      void refreshCommunityFeedPage(communityId);
    });
  }, [
    createdGames,
    detailLoadedByCommunityId,
    detailLoadingId,
    feedByCommunityId,
    feedLoadingMoreId,
    refreshCommunityFeedPage,
  ]);

  const loadCommunityChatMessages = useCallback(async (
    community: CommunityRecord,
    mode: "initial" | "refresh" | "older" = "initial",
  ) => {
    const communityId = community.id;
    if (!isCommunityAccessible(community, profileId, profilePhone)) {
      return;
    }

    if (chatLoadingId === communityId || chatLoadingMoreId === communityId) {
      return;
    }

    const beforeTs = mode === "older"
      ? (chatNextBeforeTsByCommunityId[communityId] ?? null)
      : null;

    if (mode === "older" && !beforeTs) {
      setChatHasMoreByCommunityId((current) => ({
        ...current,
        [communityId]: false,
      }));
      return;
    }

    if (mode === "initial") {
      setChatLoadingId(communityId);
      setChatError(null);
    } else if (mode === "older") {
      setChatLoadingMoreId(communityId);
      setChatError(null);
    }

    const existingMessages = chatByCommunityId[communityId] ?? [];
    const existingKeys = new Set(existingMessages.map((message) => getCommunityChatMessageStableKey(message)));
    const scrollNode = chatScrollRef.current;
    const shouldFollowBottom = mode !== "older" && (!scrollNode || isChatNearBottom(scrollNode));
    const previousScrollHeight = scrollNode?.scrollHeight ?? 0;
    const previousScrollTop = scrollNode?.scrollTop ?? 0;

    const response = await apiFetchCommunityChatMessages(communityId, {
      phone: profile.phone,
      clientId: profile.id,
      limit: COMMUNITY_CHAT_PAGE_SIZE,
      beforeTs: beforeTs ?? undefined,
    });

    if (response.error) {
      if (mode !== "refresh") {
        setChatError(
          communityErrorMessage(response.error, "Не удалось загрузить сообщения сообщества"),
        );
      }
      setChatLoadingId((current) => (current === communityId ? null : current));
      setChatLoadingMoreId((current) => (current === communityId ? null : current));
      return;
    }

    const nextChunk = response.data?.messages ?? [];
    const hasNewMessages = nextChunk.some((message) => !existingKeys.has(getCommunityChatMessageStableKey(message)));
    setChatByCommunityId((current) => ({
      ...current,
      [communityId]: mergeCommunityChatMessages(current[communityId] ?? [], nextChunk),
    }));
    setChatLoadedByCommunityId((current) => ({
      ...current,
      [communityId]: true,
    }));

    if (mode === "older") {
      setChatNextBeforeTsByCommunityId((current) => ({
        ...current,
        [communityId]: hasNewMessages ? (response.data?.nextBeforeTs ?? current[communityId] ?? null) : null,
      }));
      setChatHasMoreByCommunityId((current) => ({
        ...current,
        [communityId]: Boolean(
          hasNewMessages
          && response.data?.hasMore
          && response.data.nextBeforeTs
          && response.data.nextBeforeTs !== beforeTs
        ),
      }));
    } else {
      setChatNextBeforeTsByCommunityId((current) => ({
        ...current,
        [communityId]: response.data?.nextBeforeTs ?? current[communityId] ?? null,
      }));
      setChatHasMoreByCommunityId((current) => ({
        ...current,
        [communityId]: response.data?.hasMore ?? (nextChunk.length >= COMMUNITY_CHAT_PAGE_SIZE),
      }));
    }

    if (mode === "older" && hasNewMessages) {
      chatScrollActionRef.current = {
        type: "preserve",
        communityId,
        previousScrollHeight,
        previousScrollTop,
      };
    } else if ((mode === "initial" || mode === "refresh") && hasNewMessages && shouldFollowBottom) {
      chatScrollActionRef.current = {
        type: "bottom",
        communityId,
        behavior: mode === "initial" ? "auto" : "smooth",
      };
    }

    setChatLoadingId((current) => (current === communityId ? null : current));
    setChatLoadingMoreId((current) => (current === communityId ? null : current));
  }, [
    chatByCommunityId,
    chatLoadingId,
    chatLoadingMoreId,
    chatNextBeforeTsByCommunityId,
    profile.id,
    profile.phone,
    profileId,
    profilePhone,
  ]);

  useEffect(() => {
    if (activeCommunityTab !== "CHAT" || !selectedCommunity) {
      return;
    }

    if (!isCommunityAccessible(selectedCommunity, profileId, profilePhone)) {
      return;
    }

    if (!chatLoadedByCommunityId[selectedCommunity.id]) {
      void loadCommunityChatMessages(selectedCommunity, "initial");
    }

    const timer = window.setInterval(() => {
      if (document.hidden) return;
      void loadCommunityChatMessages(selectedCommunity, "refresh");
    }, 7000);

    return () => {
      window.clearInterval(timer);
    };
  }, [
    activeCommunityTab,
    chatLoadedByCommunityId,
    loadCommunityChatMessages,
    profileId,
    profilePhone,
    selectedCommunity,
  ]);

  useEffect(() => {
    if (activeCommunityTab === "CHAT" || !selectedCommunity) {
      return;
    }

    if (!isCommunityAccessible(selectedCommunity, profileId, profilePhone)) {
      return;
    }

    if (chatLoadedByCommunityId[selectedCommunity.id]) {
      return;
    }

    void loadCommunityChatMessages(selectedCommunity, "initial");
  }, [
    activeCommunityTab,
    chatLoadedByCommunityId,
    loadCommunityChatMessages,
    profileId,
    profilePhone,
    selectedCommunity,
  ]);

  const maxMembers = communities.reduce(
    (count, community) => Math.max(count, getCommunityGraphWeight(community)),
    1,
  );

  const graphLayout = useMemo(() => {
    const total = Math.max(communities.length, 1);
    const baseCommunities = pickBaseCommunities(communities);
    const baseIds = baseCommunities.map((community) => community.id);
    const baseIdSet = new Set(baseIds);
    const defaultConnectionIds = new Set<string>();
    const sizeFor = (community: CommunityRecord) => clamp(
      58,
      58 + (getCommunityGraphWeight(community) / maxMembers) * 26 - Math.max(0, total - 4) * 2,
      92,
    );
    const baseSizeFor = (community: CommunityRecord) => clamp(
      88,
      sizeFor(community) * COMMUNITY_GRAPH_BASE_NODE_SCALE,
      138,
    );
    const skeletonCenterX = total > 6 ? 56 : 54;
    const skeletonCenterY = total > 6 ? 45 : 47;
    const baseCount = Math.max(baseCommunities.length, 1);

    const baseNodes: CommunityGraphNodeLayout[] = baseCommunities.map((community, index) => {
      const angle = baseCount === 1
        ? -Math.PI / 2
        : (-Math.PI / 2) + ((Math.PI * 2) / baseCount) * index;
      const radiusX = (
        baseCount <= 1 ? 0 : baseCount === 2 ? 18 : baseCount === 3 ? 21 : 25
      ) * COMMUNITY_GRAPH_BASE_SPACING_MULTIPLIER;
      const radiusY = (
        baseCount <= 1 ? 0 : baseCount === 2 ? 13 : baseCount === 3 ? 16 : 18
      ) * COMMUNITY_GRAPH_BASE_SPACING_MULTIPLIER;

      return {
        community,
        x: clamp(10, skeletonCenterX + Math.cos(angle) * radiusX, 90),
        y: clamp(16, skeletonCenterY + Math.sin(angle) * radiusY, 78),
        size: baseSizeFor(community),
        isBase: true,
        anchorId: null,
      };
    });

    const pushAwayFromBaseNodes = (
      initialX: number,
      initialY: number,
      nodeSize: number,
      anchorId: string | null,
    ) => {
      let nextX = initialX;
      let nextY = initialY;

      for (let iteration = 0; iteration < 2; iteration += 1) {
        baseNodes.forEach((baseNode) => {
          const extraGap = baseNode.community.id === anchorId ? 16 : 22;
          const minDistance = ((baseNode.size + nodeSize) / 2 + extraGap)
            * COMMUNITY_GRAPH_BASE_CLEARANCE_TO_PERCENT;
          const dx = nextX - baseNode.x;
          const dy = nextY - baseNode.y;
          const distance = Math.hypot(dx, dy) || 0.001;

          if (distance < minDistance) {
            const push = minDistance - distance;
            nextX += (dx / distance) * push;
            nextY += (dy / distance) * push * 0.92;
          }
        });
      }

      return {
        x: clamp(8, nextX, 92),
        y: clamp(14, nextY, 84),
      };
    };

    const baseNodeById = new Map(baseNodes.map((node) => [node.community.id, node]));
    const baseCommunityOrderById = new Map(baseIds.map((id, index) => [id, index]));
    const maxBaseOverlap = effectiveConnections.reduce((max, connection) => {
      if (baseIdSet.has(connection.left) || baseIdSet.has(connection.right)) {
        return Math.max(max, connection.overlap);
      }
      return max;
    }, 1);

    const connectionsByCommunityId = new Map<string, Array<{
      connection: CommunityConnection;
      otherId: string;
      connectionId: string;
      isOtherBase: boolean;
    }>>();
    communities.forEach((community) => {
      connectionsByCommunityId.set(community.id, []);
    });

    effectiveConnections.forEach((connection) => {
      const connectionId = getCommunityGraphConnectionId(connection.left, connection.right);
      const leftList = connectionsByCommunityId.get(connection.left);
      const rightList = connectionsByCommunityId.get(connection.right);
      leftList?.push({
        connection,
        otherId: connection.right,
        connectionId,
        isOtherBase: baseIdSet.has(connection.right),
      });
      rightList?.push({
        connection,
        otherId: connection.left,
        connectionId,
        isOtherBase: baseIdSet.has(connection.left),
      });
    });

    connectionsByCommunityId.forEach((items) => {
      items.sort((left, right) => {
        if (right.connection.overlap !== left.connection.overlap) {
          return right.connection.overlap - left.connection.overlap;
        }
        return left.otherId.localeCompare(right.otherId, "ru");
      });
    });

    const secondaryCommunities = communities.filter((community) => !baseIdSet.has(community.id));
    const secondaryDescriptors = secondaryCommunities
      .map((community) => {
        const linked = connectionsByCommunityId.get(community.id) ?? [];
        const strongestBaseConnection = linked.find((item) => item.isOtherBase) ?? null;
        const strongestConnection = linked[0] ?? null;
        return {
          community,
          strongestBaseConnection,
          strongestConnection,
        };
      })
      .sort((left, right) => {
        const baseDiff = (right.strongestBaseConnection?.connection.overlap ?? -1)
          - (left.strongestBaseConnection?.connection.overlap ?? -1);
        if (baseDiff !== 0) return baseDiff;
        const overallDiff = (right.strongestConnection?.connection.overlap ?? -1)
          - (left.strongestConnection?.connection.overlap ?? -1);
        if (overallDiff !== 0) return overallDiff;
        const weightDiff = getCommunityGraphWeight(right.community) - getCommunityGraphWeight(left.community);
        if (weightDiff !== 0) return weightDiff;
        return left.community.name.localeCompare(right.community.name, "ru");
      });

    const secondaryMetaById = new Map<string, {
      anchorId: string | null;
      defaultConnectionId: string | null;
      anchorOverlap: number;
    }>();

    secondaryDescriptors.forEach((descriptor, index) => {
      let anchorId = descriptor.strongestBaseConnection?.otherId ?? null;
      if (!anchorId && descriptor.strongestConnection) {
        const peerId = descriptor.strongestConnection.otherId;
        anchorId = baseIdSet.has(peerId)
          ? peerId
          : secondaryMetaById.get(peerId)?.anchorId ?? null;
      }
      if (!anchorId) {
        anchorId = baseIds[index % Math.max(baseIds.length, 1)] ?? null;
      }

      secondaryMetaById.set(descriptor.community.id, {
        anchorId,
        defaultConnectionId: descriptor.strongestBaseConnection?.connectionId
          ?? descriptor.strongestConnection?.connectionId
          ?? null,
        anchorOverlap: descriptor.strongestBaseConnection?.connection.overlap ?? 0,
      });
    });

    const secondaryByAnchorId = new Map<string, typeof secondaryDescriptors>();
    secondaryDescriptors.forEach((descriptor) => {
      const anchorId = secondaryMetaById.get(descriptor.community.id)?.anchorId;
      if (!anchorId) return;
      const current = secondaryByAnchorId.get(anchorId) ?? [];
      current.push(descriptor);
      secondaryByAnchorId.set(anchorId, current);
      const defaultConnectionId = secondaryMetaById.get(descriptor.community.id)?.defaultConnectionId;
      if (defaultConnectionId) {
        defaultConnectionIds.add(defaultConnectionId);
      }
    });

    const secondaryNodes: CommunityGraphNodeLayout[] = [];

    secondaryByAnchorId.forEach((items, anchorId) => {
      const anchorNode = baseNodeById.get(anchorId);
      if (!anchorNode) return;

      const baseIndex = baseCommunityOrderById.get(anchorId) ?? 0;
      const outwardAngle = baseCount <= 1
        ? -Math.PI / 2
        : Math.atan2(anchorNode.y - skeletonCenterY, anchorNode.x - skeletonCenterX);
      const slotCount = baseCount <= 1 ? Math.max(items.length, 1) : Math.min(items.length, 5);
      const arcSpread = slotCount <= 1 ? 0 : clamp(0.9, 0.58 * (slotCount - 1), 2.4);

      items.forEach((descriptor, index) => {
        const meta = secondaryMetaById.get(descriptor.community.id);
        const overlapStrength = meta?.anchorOverlap ?? 0;
        const normalizedStrength = maxBaseOverlap > 0 ? overlapStrength / maxBaseOverlap : 0;
        const secondarySize = sizeFor(descriptor.community);
        const ringIndex = baseCount <= 1 ? Math.floor(index / 6) : Math.floor(index / slotCount);
        const slotIndex = baseCount <= 1 ? index % Math.max(items.length, 1) : index % slotCount;
        const angle = baseCount <= 1
          ? (-Math.PI / 2) + ((Math.PI * 2) / Math.max(items.length, 1)) * slotIndex
          : outwardAngle
              + (slotCount === 1 ? 0 : (-arcSpread / 2) + (arcSpread * slotIndex) / (slotCount - 1))
              + (ringIndex === 0 ? 0 : (ringIndex % 2 === 0 ? 0.12 : -0.12) * ringIndex);
        const minimumOrbitRadius = ((anchorNode.size + secondarySize) / 2 + 18)
          * COMMUNITY_GRAPH_BASE_CLEARANCE_TO_PERCENT;
        const orbitRadius = Math.max(
          minimumOrbitRadius,
          baseCount <= 1
            ? 22 + ringIndex * 10 + (1 - normalizedStrength) * 7
            : 18 + (1 - normalizedStrength) * 16 + ringIndex * 10,
        );
        const rawX = anchorNode.x + Math.cos(angle) * orbitRadius;
        const rawY = anchorNode.y + Math.sin(angle) * orbitRadius * 0.86;
        const adjusted = pushAwayFromBaseNodes(rawX, rawY, secondarySize, meta?.anchorId ?? null);

        secondaryNodes.push({
          community: descriptor.community,
          x: adjusted.x,
          y: adjusted.y,
          size: secondarySize,
          isBase: false,
          anchorId: meta?.anchorId ?? (baseIds[baseIndex] ?? null),
        });
      });
    });

    const positionedNodeIds = new Set([
      ...baseNodes.map((node) => node.community.id),
      ...secondaryNodes.map((node) => node.community.id),
    ]);
    const orphanNodes: CommunityGraphNodeLayout[] = communities
      .filter((community) => !positionedNodeIds.has(community.id))
      .map((community, index) => {
        const angle = (-Math.PI / 2) + ((Math.PI * 2) / Math.max(communities.length, 1)) * index;
        return {
          community,
          x: clamp(14, 50 + Math.cos(angle) * 33, 86),
          y: clamp(20, 50 + Math.sin(angle) * 26, 80),
          size: sizeFor(community),
          isBase: false,
          anchorId: null,
        };
      });

    return {
      nodes: [...baseNodes, ...secondaryNodes, ...orphanNodes],
      baseIdSet,
      defaultConnectionIds,
    };
  }, [communities, effectiveConnections, maxMembers]);

  const graphNodes = graphLayout.nodes;

  const nodePositionById = useMemo(
    () => new Map(graphNodes.map((node) => [node.community.id, node])),
    [graphNodes],
  );

  const graphEdges = useMemo<CommunityGraphEdgeLayout[]>(() => {
    const visibleConnectionIds = new Set(graphLayout.defaultConnectionIds);

    effectiveConnections.forEach((connection) => {
      if (graphLayout.baseIdSet.has(connection.left) && graphLayout.baseIdSet.has(connection.right)) {
        visibleConnectionIds.add(getCommunityGraphConnectionId(connection.left, connection.right));
      }
      if (
        expandedGraphCommunityId
        && (connection.left === expandedGraphCommunityId || connection.right === expandedGraphCommunityId)
      ) {
        visibleConnectionIds.add(getCommunityGraphConnectionId(connection.left, connection.right));
      }
    });

    return effectiveConnections
      .map((connection) => {
        const connectionId = getCommunityGraphConnectionId(connection.left, connection.right);
        if (!visibleConnectionIds.has(connectionId)) return null;

        const leftNode = nodePositionById.get(connection.left);
        const rightNode = nodePositionById.get(connection.right);
        if (!leftNode || !rightNode) return null;

        const isExpanded = Boolean(
          expandedGraphCommunityId
          && (connection.left === expandedGraphCommunityId || connection.right === expandedGraphCommunityId),
        );

        return {
          id: connectionId,
          x1: leftNode.x,
          y1: leftNode.y,
          x2: rightNode.x,
          y2: rightNode.y,
          stroke: isExpanded ? "rgba(106, 79, 214, 0.52)" : "rgba(69, 62, 88, 0.32)",
          strokeWidth: (isExpanded ? 1.9 : 1.15) + connection.overlap * (isExpanded ? 0.98 : 0.78),
          opacity: isExpanded
            ? clamp(0.34, 0.26 + connection.overlap * 0.14, 0.76)
            : clamp(0.18, 0.12 + connection.overlap * 0.09, 0.5),
        };
      })
      .filter((item): item is CommunityGraphEdgeLayout => item !== null);
  }, [effectiveConnections, expandedGraphCommunityId, graphLayout, nodePositionById]);

  const graphView = useMemo(() => {
    const width = graphViewport.width;
    const height = graphViewport.height;
    if (!width || !height) {
      const scale = clamp(
        COMMUNITY_GRAPH_MIN_ZOOM,
        graphZoomOverride ?? COMMUNITY_GRAPH_DEFAULT_ZOOM,
        COMMUNITY_GRAPH_MAX_ZOOM,
      );
      return {
        scale,
        offsetX: 0,
        offsetY: 0,
      };
    }

    const labelHeight = width <= 420 ? 34 : 38;
    const lockHeight = 24;
    const glowSpread = 12;
    const bounds = graphNodes.map(({ community, x, y, size }) => {
      const centerX = (x / 100) * width;
      const centerY = (y / 100) * height;
      const radius = size / 2 + glowSpread;
      return {
        minX: centerX - radius,
        maxX: centerX + radius,
        minY: centerY - radius - (community.visibility === "CLOSED" ? lockHeight : 0),
        maxY: centerY + radius + 9 + labelHeight,
      };
    });

    const createCenterX = COMMUNITY_GRAPH_CREATE_NODE.left + COMMUNITY_GRAPH_CREATE_NODE.size / 2;
    const createCenterY = COMMUNITY_GRAPH_CREATE_NODE.top + COMMUNITY_GRAPH_CREATE_NODE.size / 2;
    bounds.push({
      minX: createCenterX - COMMUNITY_GRAPH_CREATE_NODE.size / 2,
      maxX: createCenterX + COMMUNITY_GRAPH_CREATE_NODE.size / 2,
      minY: createCenterY - COMMUNITY_GRAPH_CREATE_NODE.size / 2,
      maxY: createCenterY + COMMUNITY_GRAPH_CREATE_NODE.size / 2,
    });

    const minX = Math.min(...bounds.map((item) => item.minX));
    const maxX = Math.max(...bounds.map((item) => item.maxX));
    const minY = Math.min(...bounds.map((item) => item.minY));
    const maxY = Math.max(...bounds.map((item) => item.maxY));

    const availableWidth = Math.max(
      120,
      width - COMMUNITY_GRAPH_SAFE_PADDING.left - COMMUNITY_GRAPH_SAFE_PADDING.right,
    );
    const availableHeight = Math.max(
      120,
      height - COMMUNITY_GRAPH_SAFE_PADDING.top - COMMUNITY_GRAPH_SAFE_PADDING.bottom,
    );
    const contentWidth = Math.max(1, maxX - minX);
    const contentHeight = Math.max(1, maxY - minY);

    const autoScale = clamp(
      COMMUNITY_GRAPH_MIN_ZOOM,
      Math.min(
        COMMUNITY_GRAPH_DEFAULT_ZOOM,
        Math.min(availableWidth / contentWidth, availableHeight / contentHeight) * 0.96,
      ),
      COMMUNITY_GRAPH_DEFAULT_ZOOM,
    );
    const scale = clamp(
      COMMUNITY_GRAPH_MIN_ZOOM,
      graphZoomOverride ?? autoScale,
      COMMUNITY_GRAPH_MAX_ZOOM,
    );
    const targetCenterX = COMMUNITY_GRAPH_SAFE_PADDING.left + availableWidth / 2;
    const targetCenterY = COMMUNITY_GRAPH_SAFE_PADDING.top + availableHeight / 2;
    const contentCenterX = (minX + maxX) / 2;
    const contentCenterY = (minY + maxY) / 2;

    return {
      scale,
      offsetX: targetCenterX / scale - contentCenterX,
      offsetY: targetCenterY / scale - contentCenterY,
    };
  }, [graphNodes, graphViewport.height, graphViewport.width, graphZoomOverride]);

  const currentFeed = useMemo(
    () => (selectedCommunity ? (feedByCommunityId[selectedCommunity.id] ?? []) : []),
    [feedByCommunityId, selectedCommunity],
  );
  const currentFeedHasMore = selectedCommunity
    ? (feedHasMoreByCommunityId[selectedCommunity.id] ?? currentFeed.length >= COMMUNITY_FEED_PAGE_SIZE)
    : false;
  const currentFeedGameIds = useMemo(() => (
    Array.from(
      new Set(
        currentFeed
          .filter((post) => post.kind === "GAME")
          .map((post) => post.relatedGameId?.trim() || "")
          .filter((gameId) => Boolean(gameId) && !isCommunityPaymentRefGameId(gameId)),
      ),
    )
  ), [currentFeed]);
  const upcomingCreatedGames = useMemo(
    () => createdGames.filter((game) => isUpcomingGameRecord(game)),
    [createdGames],
  );

  useEffect(() => {
    if (feedFormState.kind !== "GAME" || !feedFormState.relatedGameId) {
      return;
    }

    const hasSelectedUpcomingGame = upcomingCreatedGames.some((game) => game.id === feedFormState.relatedGameId);
    if (hasSelectedUpcomingGame) {
      return;
    }

    setFeedFormState((current) => (
      current.kind === "GAME" && current.relatedGameId
        ? { ...current, relatedGameId: "" }
        : current
    ));
  }, [feedFormState.kind, feedFormState.relatedGameId, upcomingCreatedGames]);

  useEffect(() => {
    if (feedFormState.kind !== "TOURNAMENT" || !feedFormState.relatedTournamentId) {
      return;
    }

    const hasSelectedTournament = feedTournamentOptions.some(
      (option) => option.tournament.id === feedFormState.relatedTournamentId,
    );
    if (hasSelectedTournament || feedTournamentOptionsLoading) {
      return;
    }

    setFeedFormState((current) => (
      current.kind === "TOURNAMENT" && current.relatedTournamentId
        ? { ...current, relatedTournamentId: "" }
        : current
    ));
  }, [
    feedFormState.kind,
    feedFormState.relatedTournamentId,
    feedTournamentOptions,
    feedTournamentOptionsLoading,
  ]);

  useEffect(() => {
    if (!isFeedComposerOpen || feedFormState.kind !== "TOURNAMENT") {
      return;
    }

    let disposed = false;
    let timedOut = false;
    const abortController = new AbortController();
    const timeoutId = window.setTimeout(() => {
      timedOut = true;
      abortController.abort();
    }, COMMUNITY_TOURNAMENT_DISCOVERY_TIMEOUT_MS);

    const currentUserId = (selectedCommunityMember?.id ?? currentMember.id ?? "").trim() || null;

    const loadFeedTournamentOptions = async () => {
      setFeedTournamentOptionsLoading(true);
      setFeedTournamentOptionsError(null);

      const today = new Date();
      const todayKey = formatCommunityApiDate(today);
      const lastDateKey = formatCommunityApiDate(addDays(today, COMMUNITY_TOURNAMENT_LOOKAHEAD_DAYS));
      const exerciseResponse = await apiFetchExercisesByPeriod(todayKey, lastDateKey, {
        size: 2_000,
        fetchAllPages: true,
        retries: 0,
        signal: abortController.signal,
      });

      if (disposed) return;
      if (timedOut) {
        setFeedTournamentOptions([]);
        setFeedTournamentOptionsError("Viva отвечает слишком долго. Попробуйте открыть список турниров позже.");
        setFeedTournamentOptionsLoading(false);
        return;
      }
      if (exerciseResponse.error) {
        setFeedTournamentOptions([]);
        setFeedTournamentOptionsError("Не удалось загрузить список турниров.");
        setFeedTournamentOptionsLoading(false);
        return;
      }

      const candidateById = new Map<string, Exercise>();
      (exerciseResponse.data ?? [])
        .filter((exercise) => isAvailableTournamentExercise(exercise))
        .forEach((exercise) => {
          candidateById.set(exercise.id, exercise);
        });

      const candidates = Array.from(candidateById.values());
      if (candidates.length === 0) {
        setFeedTournamentOptions([]);
        setFeedTournamentOptionsLoading(false);
        return;
      }

      const options = candidates.reduce<FeedTournamentOption[]>((accumulator, tournament) => {
        const trainerMatch = isTournamentTrainer(tournament, currentUserId);
        const relatedExerciseIds = [
          String(tournament.id || "").trim(),
          resolveTournamentSignupExerciseId(tournament),
        ].filter((exerciseId): exerciseId is string => Boolean(exerciseId));
        const participantMatch = relatedExerciseIds.some((exerciseId) => (
          activeBookingExerciseIdSet.has(exerciseId)
        ));

        if (!trainerMatch && !participantMatch) {
          return accumulator;
        }

        accumulator.push({
          tournament,
          participants: [],
          relation: trainerMatch ? "trainer" : "participant",
        });
        return accumulator;
      }, []);

      options.sort((left, right) => {
        const leftTs = getExerciseTimestamp(left.tournament.timeFrom);
        const rightTs = getExerciseTimestamp(right.tournament.timeFrom);

        if (!Number.isFinite(leftTs) && !Number.isFinite(rightTs)) return 0;
        if (!Number.isFinite(leftTs)) return 1;
        if (!Number.isFinite(rightTs)) return -1;
        return leftTs - rightTs;
      });

      setFeedTournamentOptions(options);
      setFeedTournamentOptionsLoading(false);
      setFeedTournamentOptionsError(null);
    };

    void loadFeedTournamentOptions().finally(() => {
      window.clearTimeout(timeoutId);
    });

    return () => {
      disposed = true;
      window.clearTimeout(timeoutId);
      abortController.abort();
    };
  }, [
    activeBookingExerciseIdSet,
    currentMember.id,
    feedFormState.kind,
    isFeedComposerOpen,
    selectedCommunityMember?.id,
  ]);

  const feedGameRecords = useMemo(() => {
    const gameById = new Map<string, PadelGameRecord>();

    createdGames.forEach((game) => {
      const gameId = game.id?.trim() || "";
      if (!gameId) return;
      gameById.set(gameId, game);
    });

    currentFeedGameIds.forEach((gameId) => {
      const cachedGame = feedGameRecordById[gameId];
      if (!cachedGame) return;
      gameById.set(gameId, mergeGameRecord(gameById.get(gameId), cachedGame));
    });

    return Array.from(gameById.values());
  }, [createdGames, currentFeedGameIds, feedGameRecordById]);
  const currentFeedEntriesRaw = selectedCommunity
    ? buildFeedEntries({
      community: selectedCommunity,
      posts: currentFeed,
      games: feedGameRecords,
      tournamentStats: feedTournamentStatsById,
      currentUser: {
        id: currentMember.id,
        phone: currentMember.phone,
      },
    })
    : [];
  const shouldApplyInitialFeedLimits = Boolean(
    selectedCommunity
    && currentFeedHasMore
    && !feedInitialLimitLiftedByCommunityId[selectedCommunity.id],
  );
  const currentFeedEntries = shouldApplyInitialFeedLimits
    ? applyInitialFeedEntryLimits(currentFeedEntriesRaw)
    : currentFeedEntriesRaw;
  const currentChatMessages = selectedCommunity ? (chatByCommunityId[selectedCommunity.id] ?? []) : [];
  const currentChatHasMore = selectedCommunity
    ? (chatHasMoreByCommunityId[selectedCommunity.id] ?? false)
    : false;
  const isCurrentFeedLoadingMore = selectedCommunity ? feedLoadingMoreId === selectedCommunity.id : false;
  const isCurrentChatLoading = selectedCommunity ? chatLoadingId === selectedCommunity.id : false;
  const isCurrentChatLoadingMore = selectedCommunity ? chatLoadingMoreId === selectedCommunity.id : false;
  const isCurrentChatSending = selectedCommunity ? chatSendingId === selectedCommunity.id : false;

  const mapCommunityCommentToNewsComment = useCallback((comment: CommunityPostComment): NewsComment => {
    const currentUserId = (selectedCommunityMember?.id ?? currentMember.id ?? "").trim() || null;
    const currentUserPhone = normalizePhone(selectedCommunityMember?.phone ?? currentMember.phone ?? profile.phone);
    const authorId = (comment.authorId || "").trim() || null;
    const authorPhone = normalizePhone(comment.authorPhone);

    return {
      id: comment.id,
      authorName: comment.authorName,
      text: comment.text,
      createdAt: comment.createdAt,
      isOwn: Boolean(
        (authorId && currentUserId && authorId === currentUserId)
        || (authorPhone && currentUserPhone && authorPhone === currentUserPhone),
      ),
    };
  }, [currentMember.id, currentMember.phone, profile.phone, selectedCommunityMember?.id, selectedCommunityMember?.phone]);

  const mapCommunityThreadToNewsThread = useCallback((thread: CommunityPostThread): NewsThreadData => ({
    likes: thread.likesCount,
    dislikes: thread.dislikesCount,
    commentsCount: thread.commentsCount,
    reaction: mapCommunityReactionToNewsReaction(thread.viewerReaction),
    comments: thread.comments.map(mapCommunityCommentToNewsComment),
  }), [mapCommunityCommentToNewsComment]);

  const syncSelectedCommunityPostThread = useCallback((postId: string, thread: CommunityPostThread) => {
    if (!selectedCommunity) return;

    setFeedByCommunityId((current) => ({
      ...current,
      [selectedCommunity.id]: updateCommunityPostById(
        current[selectedCommunity.id] ?? [],
        postId,
        (post) => applyCommunityThreadToPost(post, thread),
      ),
    }));
  }, [selectedCommunity]);

  const handleLoadNewsThread = useCallback(async (news: News) => {
    if (!selectedCommunity) {
      throw new Error("Сообщество не выбрано.");
    }

    const response = await apiFetchCommunityPostThread(selectedCommunity.id, news.id, {
      phone: profile.phone,
      clientId: profile.id,
    });

    if (response.error || !response.data) {
      throw new Error(
        communityErrorMessage(response.error, "Не удалось загрузить обсуждение новости."),
      );
    }

    syncSelectedCommunityPostThread(news.id, response.data);
    return mapCommunityThreadToNewsThread(response.data);
  }, [mapCommunityThreadToNewsThread, profile.id, profile.phone, selectedCommunity, syncSelectedCommunityPostThread]);

  const handlePersistNewsReaction = useCallback(async (news: News, reaction: NewsReaction) => {
    if (!selectedCommunity) {
      throw new Error("Сообщество не выбрано.");
    }

    const response = await apiSetCommunityPostReaction(selectedCommunity.id, news.id, {
      member: currentMember,
      reaction: mapNewsReactionToCommunityReaction(reaction),
    });

    if (response.error) {
      throw new Error(
        communityErrorMessage(response.error, "Не удалось сохранить реакцию новости."),
      );
    }

    setFeedByCommunityId((current) => ({
      ...current,
      [selectedCommunity.id]: updateCommunityPostById(
        current[selectedCommunity.id] ?? [],
        news.id,
        (post) => {
          const nextPost = applyCommunityReactionToPost(post, reaction);
          if (typeof response.data?.likesCount === "number") {
            nextPost.likesCount = response.data.likesCount;
          }
          if (typeof response.data?.dislikesCount === "number") {
            nextPost.dislikesCount = response.data.dislikesCount;
          }
          nextPost.viewerReaction = mapNewsReactionToCommunityReaction(reaction);
          return nextPost;
        },
      ),
    }));
  }, [currentMember, selectedCommunity]);

  const handlePersistNewsComment = useCallback(async (news: News, text: string) => {
    if (!selectedCommunity) {
      throw new Error("Сообщество не выбрано.");
    }

    const response = await apiCreateCommunityPostComment(selectedCommunity.id, news.id, {
      member: currentMember,
      text,
    });

    if (response.error || !response.data) {
      throw new Error(
        communityErrorMessage(response.error, "Не удалось отправить комментарий."),
      );
    }

    setFeedByCommunityId((current) => ({
      ...current,
      [selectedCommunity.id]: updateCommunityPostById(
        current[selectedCommunity.id] ?? [],
        news.id,
        incrementCommunityPostComments,
      ),
    }));

    return mapCommunityCommentToNewsComment(response.data);
  }, [currentMember, mapCommunityCommentToNewsComment, selectedCommunity]);

  useEffect(() => {
    if (!selectedCommunity) return;
    const pendingAction = chatScrollActionRef.current;
    if (!pendingAction || pendingAction.communityId !== selectedCommunity.id) return;

    const scrollNode = chatScrollRef.current;
    if (!scrollNode) return;

    if (pendingAction.type === "preserve") {
      const delta = scrollNode.scrollHeight - pendingAction.previousScrollHeight;
      scrollNode.scrollTop = pendingAction.previousScrollTop + Math.max(0, delta);
    } else {
      scrollNode.scrollTo({
        top: scrollNode.scrollHeight,
        behavior: pendingAction.behavior,
      });
    }

    chatScrollActionRef.current = null;
  }, [currentChatMessages.length, selectedCommunity]);

  const communityStoryMetricsById = useMemo(() => {
    return joinedCommunities.reduce<Record<string, CommunityStoryMetrics>>((result, community) => {
      result[community.id] = getCommunityStoryMetrics(
        community,
        feedByCommunityId[community.id] ?? [],
      );
      return result;
    }, {});
  }, [joinedCommunities, feedByCommunityId]);
  const communityUnreadStateById = useMemo(() => {
    return joinedCommunities.reduce<Record<string, boolean>>((result, community) => {
      const metrics = communityStoryMetricsById[community.id];
      const latestActivityTs = metrics?.latestActivityTs ?? null;
      const lastSeenTs = communityLastSeenById[community.id] ?? 0;
      result[community.id] = Boolean(latestActivityTs && latestActivityTs > lastSeenTs);
      return result;
    }, {});
  }, [joinedCommunities, communityLastSeenById, communityStoryMetricsById]);
  const communityChatUnreadCountById = useMemo(() => {
    return communities.reduce<Record<string, number>>((result, community) => {
      const messages = chatByCommunityId[community.id] ?? [];
      const lastReadTs = communityChatLastReadById[community.id] ?? 0;

      result[community.id] = messages.reduce((count, message) => {
        const messageTs = getCommunityChatMessageTimestamp(message);
        if (!messageTs || messageTs <= lastReadTs) {
          return count;
        }

        const authorId = (message.authorId || "").trim();
        const authorPhone = normalizePhone(message.authorPhone);
        const isMine =
          (authorId && authorId === profileId)
          || Boolean(authorPhone && authorPhone === profilePhone);

        return isMine ? count : count + 1;
      }, 0);

      return result;
    }, {});
  }, [chatByCommunityId, communities, communityChatLastReadById, profileId, profilePhone]);
  const currentChatUnreadCount = selectedCommunity
    ? (communityChatUnreadCountById[selectedCommunity.id] ?? 0)
    : 0;
  const currentChatUnreadBadgeCount = Math.min(9, currentChatUnreadCount);
  const hidePendingRanking = (pointsRequest === "default" || leaguePointsEnabled)
    && (rankingRefreshError || rankingRefreshLoadingId);
  const currentBackendRanking = selectedCommunity && !hidePendingRanking
    ? (rankingByCommunityId[selectedCommunity.id]?.[buildCommunityRankingCacheKey(activeRankingPeriod, rankingSourceType, rankingMonthStartTs)] ?? null)
    : null;
  const [communitySubscriptionOpen, setCommunitySubscriptionOpen] = useState(false);
  useEffect(() => { setCommunitySubscriptionOpen(false); }, [selectedCommunityId]);
  const [activeLeagueDivision, setActiveLeagueDivision] = useState<string | null>(null);
  useEffect(() => { setActiveLeagueDivision(null); }, [selectedCommunityId]);
  const leagueTables = currentBackendRanking?.leagueTables ?? [];
  const leagueTable = showOfficialLeagueTable
    ? leagueTables.find(table => table.id === TIME_FOR_FRIENDS_LEAGUE_DIVISION_ID)
    : leagueTables.find(table => table.id === activeLeagueDivision) ?? leagueTables[0];
  const currentRankingData = useMemo(() => {
    if (!selectedCommunity) {
      return { rows: [], confirmedGamesCount: 0 } satisfies CommunityRankingData;
    }

    if (!currentBackendRanking) {
      return { rows: [], confirmedGamesCount: 0 } satisfies CommunityRankingData;
    }
    if (leaguePointsEnabled && leagueTable) {
      return buildLeagueRankingData(selectedCommunity, currentBackendRanking, leagueTable.rows, activeRankingType);
    }
    if (showOfficialLeagueTable || showGenericLeagueTable) {
      return leagueTable ? buildCommunityRankingDataFromBackend(selectedCommunity, { ...currentBackendRanking, items: leagueTable.rows, rows: leagueTable.rows })
        : { rows: [], confirmedGamesCount: 0 } satisfies CommunityRankingData;
    }
    return buildCommunityRankingDataFromBackend(selectedCommunity, currentBackendRanking);
  }, [currentBackendRanking, selectedCommunity, leagueTable, showOfficialLeagueTable, showGenericLeagueTable, leaguePointsEnabled, activeRankingType]);
  const currentRankingRows = currentRankingData.rows;
  const currentRankingGamesCount = currentRankingData.confirmedGamesCount;
  const isCurrentRankingLoading = selectedCommunity
    ? rankingRefreshLoadingId === selectedCommunity.id
    : false;
  const manageableCommunities = useMemo(() => (
    communities.filter((community) => {
      const member = findCommunityMember(community, profileId, profilePhone);
      return member?.role === "OWNER" || member?.role === "ADMIN";
    })
  ), [communities, profileId, profilePhone]);
  const canChatInSelectedCommunity = selectedCommunity
    ? isCommunityMember(selectedCommunity, profileId, profilePhone)
    : false;
  const handleOpenRatingBreakdown = useCallback((
    row: CommunityRankingRowModel,
  ) => {
    if (!onOpenLevelsInfo || !selectedCommunity) return;

    const normalizedRowPhone = normalizePhone(row.phone);
    const isCurrentUser = Boolean(
      (row.id && profileId && row.id === profileId)
      || (normalizedRowPhone && profilePhone && normalizedRowPhone === profilePhone),
    );
    const leaguePeriodLabel = activeRankingPeriod === "all" ? "Все время"
      : new Date(rankingMonthStartTs).toLocaleString("ru-RU", { month: "long", year: "numeric", timeZone: "Europe/Moscow" });
    const defaultTab = activeRankingType === "games"
      ? "games"
      : activeRankingType === "tournaments"
        ? "tournaments"
        : "overall";

    onOpenLevelsInfo({
      ratingBreakdown: {
        communityId: selectedCommunity.id,
        communityName: selectedCommunity.name,
        updatedAt: currentBackendRanking?.updatedAt ?? null,
        calculationVersion: currentBackendRanking?.calculationVersion ?? null,
        leaguePeriodLabel: leaguePointsEnabled ? leaguePeriodLabel : undefined,
        leagueHistory: leaguePointsEnabled && row.id ? {
          latestMonth: currentMonthStartTs,
          selectedMonth: pointsMonthStart,
          loadScore: async (start) => {
            if (start === pointsMonthStart) return row.overallScore;
            const { data, error } = await apiFetchCommunityRanking(selectedCommunity.id, {
              phone: profile.phone, clientId: profile.id, includePlayerLevels: false,
              tab: "tournaments", period: "month", points: "month", pointsMonthStart: start,
            });
            const division = data?.leagueTables?.find(table => table.id === TIME_FOR_FRIENDS_LEAGUE_DIVISION_ID);
            if (error || !data || !division) throw new Error("Месяц недоступен");
            const standings = buildLeagueRankingData(selectedCommunity, data, division.rows, activeRankingType);
            return standings.rows.find(player => player.id === row.id)?.overallScore ?? null;
          },
        } : undefined,
        openedFromTab: activeRankingType,
        defaultTab,
        player: {
          id: row.id,
          phone: row.phone,
          name: row.name,
          avatarUrl: row.avatar,
          rank: row.rank,
          isCurrentUser,
        },
        metrics: {
          currentLevel: row.currentLevel,
          levelDelta: row.ratingDeltaSum,
          lastRatingDelta: row.lastRatingDelta,
          lastRatingChangedAt: row.lastRatingChangedAt,
          gamesPlayed: row.matchesPlayed,
          gamesWon: row.matchesWon,
          gamesLost: row.matchesLost,
          setsWon: row.setsWon,
          gamesWonCount: row.gamesWon,
          gamesDiff: row.gamesDiff,
          gamesRawScore: row.gamesRawScore,
          gamesReliabilityFactor: row.gamesReliabilityFactor,
          gamesScore: row.gamesScore,
          gamesNormalized: row.gamesNormalized,
          gameResults: row.gameResults,
          monthlyPoints: row.monthlyPoints,
          tournamentsPlayed: row.tournamentsPlayed,
          tournamentMatchesWon: row.tournamentMatchesWon,
          tournamentPointsScored: row.tournamentPointsScored,
          tournamentPointsDiff: row.tournamentPointsDiff,
          bestPlace: row.bestPlace,
          averagePlace: row.averagePlace,
          tournamentRawScore: row.tournamentRawScore,
          tournamentReliabilityFactor: row.tournamentReliabilityFactor,
          tournamentScore: row.tournamentScore,
          tournamentNormalized: row.tournamentNormalized,
          visitsAttended: row.visitsAttended,
          activityScore: row.activityScore,
          overallScore: row.overallScore,
          lastActivityAt: row.lastActivityAt,
        },
      },
    });
  }, [
    activeRankingType,
    activeRankingPeriod,
    leaguePointsEnabled,
    rankingMonthStartTs,
    currentMonthStartTs,
    pointsMonthStart,
    profile.id,
    profile.phone,
    currentBackendRanking?.calculationVersion,
    currentBackendRanking?.updatedAt,
    onOpenLevelsInfo,
    profileId,
    profilePhone,
    selectedCommunity,
  ]);

  const handleSelectCommunitySectionNav = useCallback((itemId: CommunitySecondaryNavItemId) => {
    if (itemId === "feed") {
      setActiveCommunityTab("FEED");
      return;
    }
    if (itemId === "chat") {
      setActiveCommunityTab("CHAT");
      return;
    }
    setActiveCommunityTab("RANKING");
  }, []);

  const handleSelectCommunityBottomNav = useCallback((itemId: CommunityBottomNavItemId) => {
    if (itemId === "feed") {
      setSelectedCommunityId(null);
      setActiveCommunityTab("FEED");
      onOpenHome?.();
      return;
    }
    if (itemId === "table") {
      window.location.href = appendCurrentAuthModeToNavigableUrl(GAME_FIND_PATH).toString();
      return;
    }
    if (itemId === "chat") {
      setActiveCommunityTab("CHAT");
      return;
    }
    setSelectedCommunityId(null);
    setActiveCommunityTab("FEED");
    onOpenProfile?.();
  }, [onOpenHome, onOpenProfile]);

  const handleLoadMoreChat = useCallback(async () => {
    if (!selectedCommunity) return;
    if (!currentChatHasMore) return;
    if (chatLoadingId === selectedCommunity.id || chatLoadingMoreId === selectedCommunity.id) return;
    await loadCommunityChatMessages(selectedCommunity, "older");
  }, [
    chatLoadingId,
    chatLoadingMoreId,
    currentChatHasMore,
    loadCommunityChatMessages,
    selectedCommunity,
  ]);

  const handleCommunityChatScroll = useCallback((event: ReactUIEvent<HTMLDivElement>) => {
    if (event.currentTarget.scrollTop > 48) return;
    void handleLoadMoreChat();
  }, [handleLoadMoreChat]);

  const handleLoadMoreFeed = useCallback(async () => {
    if (!selectedCommunity) return;
    if (!isCommunityAccessible(selectedCommunity, profileId, profilePhone)) return;
    if (detailLoadingId === selectedCommunity.id || feedLoadingMoreId === selectedCommunity.id) return;
    if (!currentFeedHasMore) return;

    const previousCount = currentFeed.length;
    const currentNextBeforeTs = feedNextBeforeTsByCommunityId[selectedCommunity.id] ?? null;
    if (!currentNextBeforeTs) {
      setFeedHasMoreByCommunityId((current) => ({
        ...current,
        [selectedCommunity.id]: false,
      }));
      return;
    }

    setFeedInitialLimitLiftedByCommunityId((current) => ({
      ...current,
      [selectedCommunity.id]: true,
    }));
    setFeedLoadingMoreId(selectedCommunity.id);

    const response = await apiFetchCommunityFeed(selectedCommunity.id, {
      phone: profile.phone,
      clientId: profile.id,
      limit: COMMUNITY_FEED_PAGE_SIZE,
      beforeTs: currentNextBeforeTs,
    });

    if (response.error) {
      setDetailError(
        communityErrorMessage(response.error, "Не удалось подгрузить дополнительные события сообщества"),
      );
      setFeedLoadingMoreId(null);
      return;
    }

    const nextChunk = response.data?.posts ?? [];
    const nextPosts = mergeCommunityPosts([...currentFeed, ...nextChunk]);
    const appendedCount = nextPosts.length - previousCount;
    setFeedByCommunityId((current) => ({
      ...current,
      [selectedCommunity.id]: nextPosts,
    }));
    setFeedNextBeforeTsByCommunityId((current) => ({
      ...current,
      [selectedCommunity.id]: appendedCount > 0 ? (response.data?.nextBeforeTs ?? currentNextBeforeTs) : null,
    }));
    setFeedHasMoreByCommunityId((current) => ({
      ...current,
      [selectedCommunity.id]: Boolean(
        appendedCount > 0
        && response.data?.hasMore
        && response.data.nextBeforeTs
        && response.data.nextBeforeTs !== currentNextBeforeTs
      ),
    }));
    setFeedLoadingMoreId(null);
  }, [
    currentFeed,
    currentFeedHasMore,
    detailLoadingId,
    feedLoadingMoreId,
    feedNextBeforeTsByCommunityId,
    profile.id,
    profile.phone,
    profileId,
    profilePhone,
    selectedCommunity,
  ]);
  const settingsMembers = selectedCommunity
    ? [...selectedCommunity.members].sort((left, right) => {
      const roleDiff = getCommunityRolePriority(left.role) - getCommunityRolePriority(right.role);
      if (roleDiff !== 0) return roleDiff;
      if (right.levelScore !== left.levelScore) return right.levelScore - left.levelScore;
      return left.name.localeCompare(right.name, "ru");
    })
    : [];
  const communityDetailTabs = [
    { id: "FEED" as const, label: "Лента" },
    { id: "CHAT" as const, label: "Чат" },
    { id: "RANKING" as const, label: "Рейтинг" },
    ...(canManageSelectedCommunity ? [{ id: "SETTINGS" as const, label: "Настройки" }] : []),
  ];

  const applyActionResponse = (action: CommunityActionResponse | null) => {
    if (!action) return;

    const nextCommunity = action.community;
    if (nextCommunity) {
      setCommunities((current) => upsertCommunity(current, nextCommunity, communityOrderIdsRef.current));
    }

    const nextFeedPost = action.feedPost;
    if (nextFeedPost && isVisibleCommunityPostKind(nextFeedPost.kind)) {
      setFeedByCommunityId((current) => ({
        ...current,
        [nextFeedPost.communityId]: prependPost(current[nextFeedPost.communityId] ?? [], nextFeedPost),
      }));

      const nextPostTs = getCommunityPostActivityTs(nextFeedPost);
      if (nextPostTs !== null) {
        setCommunities((current) => current.map((community) => (
          community.id === nextFeedPost.communityId
            ? withCommunityVisibleFeedActivity(community, nextPostTs, nextFeedPost.publishedAt)
            : community
        )));
      }
    }

    if (nextCommunity) {
      setDetailLoadedByCommunityId((current) => ({
        ...current,
        [nextCommunity.id]: true,
      }));
    }
  };

  const getCommunityLogoSrc = useCallback((community: CommunityRecord) => {
    const candidates = buildCommunityLogoCandidates(community);
    const signature = candidates.join("|");
    const fallbackState = communityLogoFallbackById[community.id];
    const index = fallbackState?.signature === signature ? fallbackState.index : 0;
    return candidates[index] ?? null;
  }, [communityLogoFallbackById]);

  const handleCommunityLogoError = useCallback((community: CommunityRecord) => {
    const candidates = buildCommunityLogoCandidates(community);
    const signature = candidates.join("|");
    setCommunityLogoFallbackById((current) => {
      const fallbackState = current[community.id];
      const index = fallbackState?.signature === signature ? fallbackState.index : 0;
      const nextIndex = Math.min(index + 1, candidates.length);
      if (fallbackState?.signature === signature && fallbackState.index === nextIndex) {
        return current;
      }
      return {
        ...current,
        [community.id]: {
          signature,
          index: nextIndex,
        },
      };
    });
  }, []);

  const renderNodeFace = (community: CommunityRecord, isCompact = false) => {
    const palette = getNodePalette(community.name);
    const logoSrc = getCommunityLogoSrc(community);
    if (logoSrc) {
      return (
        <img
          src={logoSrc}
          alt={community.name}
          className="community-node-image"
          onError={() => handleCommunityLogoError(community)}
        />
      );
    }

    return (
      <div
        className={`community-node-fallback${isCompact ? " compact" : ""}`}
        style={{
          "--community-gradient-start": palette.start,
          "--community-gradient-end": palette.end,
        } as CSSProperties}
      >
        {getInitials(community.name)}
      </div>
    );
  };

  const markCommunityAsSeen = useCallback((communityId: string, seenTs = Date.now()) => {
    setCommunityLastSeenById((current) => {
      const nextSeenTs = Math.max(current[communityId] ?? 0, seenTs);
      if (current[communityId] === nextSeenTs) return current;
      return {
        ...current,
        [communityId]: nextSeenTs,
      };
    });
  }, []);

  const markCommunityChatAsRead = useCallback((communityId: string, readTs = Date.now()) => {
    setCommunityChatLastReadById((current) => {
      const nextReadTs = Math.max(current[communityId] ?? 0, readTs);
      if (current[communityId] === nextReadTs) return current;
      return {
        ...current,
        [communityId]: nextReadTs,
      };
    });
  }, []);

  useEffect(() => {
    if (!selectedCommunity) return;
    if (!isCommunityAccessible(selectedCommunity, profileId, profilePhone)) return;
    markCommunityAsSeen(selectedCommunity.id);
  }, [markCommunityAsSeen, profileId, profilePhone, selectedCommunity]);

  useEffect(() => {
    if (activeCommunityTab !== "CHAT" || !selectedCommunity) return;
    if (currentChatMessages.length === 0) return;

    const latestMessageTs = currentChatMessages.reduce(
      (maxTs, message) => Math.max(maxTs, getCommunityChatMessageTimestamp(message)),
      0,
    );

    if (latestMessageTs > 0) {
      markCommunityChatAsRead(selectedCommunity.id, latestMessageTs);
    }
  }, [activeCommunityTab, currentChatMessages, markCommunityChatAsRead, selectedCommunity]);

  const openCommunity = (community: CommunityRecord) => {
    setSelectedCommunityId(community.id);
    setFocusedCommunityId(community.id);
    setExpandedGraphCommunityId(community.id);
    setAccessMessage(null);
  };

  const handleCommunityNodeClick = (community: CommunityRecord) => {
    setFocusedCommunityId(community.id);
    setExpandedGraphCommunityId(community.id);
    setAccessMessage(null);
  };

  const handleFocusedCommunityInfoClick = (community: CommunityRecord) => {
    if (isCommunityAccessible(community, profileId, profilePhone)) {
      openCommunity(community);
      return;
    }

    setAccessMessage(`"${community.name}" закрыто. Вход только по ссылке-приглашению.`);
  };

  const handleCommunityStoryClick = (community: CommunityRecord) => {
    setFocusedCommunityId(community.id);
    if (isCommunityAccessible(community, profileId, profilePhone)) {
      openCommunity(community);
      return;
    }

    setSelectedCommunityId(null);
    setAccessMessage(`"${community.name}" закрыто. Вход только по ссылке-приглашению.`);
  };

  const handleCommunitiesHeaderClick = () => {
    const entryCommunity = joinedCommunities[0] ?? null;

    if (!entryCommunity) return;

    if (isCommunityAccessible(entryCommunity, profileId, profilePhone)) {
      openCommunity(entryCommunity);
      return;
    }

    setInviteError(null);
    setInviteValue("");
    setIsInviteOpen(true);
  };

  const handleMoveCommunity = (communityId: string, direction: -1 | 1) => {
    const currentIndex = communities.findIndex((community) => community.id === communityId);
    if (currentIndex < 0) return;

    const nextIndex = currentIndex + direction;
    if (nextIndex < 0 || nextIndex >= communities.length) return;

    const nextCommunities = [...communities];
    const [movedCommunity] = nextCommunities.splice(currentIndex, 1);
    if (!movedCommunity) return;
    nextCommunities.splice(nextIndex, 0, movedCommunity);

    setCommunities(nextCommunities);
    setCommunityOrderIds(nextCommunities.map((community) => community.id));
    setAccessMessage("Порядок кружков сообществ сохранен для этого профиля.");
  };

  const handleJoinOpenCommunity = useCallback(async (community: CommunityRecord) => {
    if (community.communityType === 'EVENT' && community.id !== EXHIBITION_COMMUNITY_ID) { setEventJoin({community}); return; }
    setJoiningCommunityId(community.id);
    setDetailError(null);
    setAccessMessage(null);

    const response = await apiAddCommunityMember(community.id, {
      member: currentMember,
    });

    setJoiningCommunityId(null);

    if (response.error) {
      if (response.status === 422 && response.data?.eventNotice) {
        setEventJoin({community,notice:response.data.eventNotice});
        return;
      }
      setAccessMessage(
        communityErrorMessage(response.error, "Не удалось вступить в сообщество"),
      );
      return;
    }

    applyActionResponse(response.data);

    if (response.data?.community) {
      setFocusedCommunityId(response.data.community.id);
      if (response.data.membershipStatus === "ACTIVE" || response.data.community.visibility === "OPEN") {
        setSelectedCommunityId(response.data.community.id);
      }
    }

    if (redirectToInviteCabinet()) {
      return;
    }

    if (response.data?.message) {
      setAccessMessage(response.data.message);
    }
  }, [currentMember, redirectToInviteCabinet]);

  const handleEventRegistration = async (registration: EventRegistration): Promise<string | null> => {
    if (!eventJoin) return 'Выберите мероприятие заново.';
    const response = eventJoin.community
      ? await apiAddCommunityMember(eventJoin.community.id, {member: currentMember, eventRegistration: registration})
      : await apiJoinCommunityByInvite({inviteCode: eventJoin.inviteCode, inviteLink: eventJoin.inviteLink, member: currentMember, eventRegistration: registration});
    if (response.error) {
      const freshNotice=response.data?.eventNotice;
      if (response.status === 422 && freshNotice && (freshNotice.revision !== registration.policyRevision || freshNotice.retentionMode !== registration.retentionMode)) {
        setEventJoin(current=>current ? {...current,notice:freshNotice} : current);
        return 'Условия анкеты обновились. Проверьте срок хранения и отправьте анкету ещё раз.';
      }
      return response.status === 422 ? 'Проверьте ФИО, компанию и электронную почту.' : communityErrorMessage(response.error, 'Не удалось сохранить анкету. Повторите попытку.');
    }
    applyActionResponse(response.data);
    if (response.data?.community) { setFocusedCommunityId(response.data.community.id); setSelectedCommunityId(response.data.community.id); }
    setEventJoin(null); setIsInviteOpen(false); setInviteValue('');
    setAccessMessage(response.data?.message || 'Анкета сохранена.');
    return null;
  };

  const handleInviteSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const inviteCode = extractInviteCode(inviteValue);
    if (!inviteCode) {
      setInviteError("Вставь ссылку-приглашение или код сообщества.");
      return;
    }

    setInviteSubmitting(true);
    setInviteError(null);

    const response = await apiJoinCommunityByInvite({
      inviteCode,
      inviteLink: inviteValue,
      member: currentMember,
    });

    setInviteSubmitting(false);

    if (response.error) {
      if (response.status === 422) { setIsInviteOpen(false); setEventJoin({inviteCode, inviteLink: inviteValue, notice: response.data?.eventNotice}); return; }
      setInviteError(
        communityErrorMessage(response.error, "Не удалось войти по приглашению"),
      );
      return;
    }

    applyActionResponse(response.data);

    const joinedCommunity = response.data?.community;
    if (joinedCommunity) {
      setFocusedCommunityId(joinedCommunity.id);
      setSelectedCommunityId(joinedCommunity.id);
    }

    setInviteValue("");
    setIsInviteOpen(false);
    if (redirectToInviteCabinet()) {
      return;
    }
    setAccessMessage(response.data?.message ?? null);
  };

  useEffect(() => {
    const inviteCode = extractInviteCode(initialInviteCode || initialInviteLink || "");
    const inviteLink = (initialInviteLink || "").trim() || buildCommunityInviteLink(inviteCode) || "";
    const dedupeKey = inviteCode ? `code:${inviteCode}` : "";

    if (!inviteCode || !inviteLink) return;
    if (inviteSubmitting) return;
    if (initialInviteHandledRef.current === dedupeKey) return;

    initialInviteHandledRef.current = dedupeKey;
    setIsInviteOpen(true);
    setInviteValue(inviteLink);
    setInviteError(null);
    setAccessMessage(null);
    setInviteSubmitting(true);

    void apiJoinCommunityByInvite({
      inviteCode,
      inviteLink,
      member: currentMember,
    }).then((response) => {
      setInviteSubmitting(false);

      if (response.error) {
        if (response.status === 422) { setIsInviteOpen(false); setEventJoin({inviteCode, inviteLink, notice: response.data?.eventNotice}); return; }
        setInviteError(
          communityErrorMessage(response.error, "Не удалось войти в сообщество по ссылке"),
        );
        return;
      }

      applyActionResponse(response.data);

      const joinedCommunity = response.data?.community;
      if (joinedCommunity) {
        setFocusedCommunityId(joinedCommunity.id);
        setSelectedCommunityId(joinedCommunity.id);
      }

      setInviteValue("");
      setIsInviteOpen(false);
      if (redirectToInviteCabinet()) {
        return;
      }
      setAccessMessage(response.data?.message ?? "Вступление в сообщество сохранено.");
    }).catch((error: unknown) => {
      setInviteSubmitting(false);
      setInviteError(error instanceof Error ? error.message : "Не удалось войти в сообщество по ссылке");
    });
  }, [currentMember, initialInviteCode, initialInviteLink, inviteSubmitting, redirectToInviteCabinet]);

  const updateGraphZoom = (nextZoom: number) => {
    setGraphZoomOverride(clamp(COMMUNITY_GRAPH_MIN_ZOOM, nextZoom, COMMUNITY_GRAPH_MAX_ZOOM));
  };

  const handleGraphWheel = (event: ReactWheelEvent<HTMLDivElement>) => {
    if (!event.ctrlKey && !event.metaKey) return;
    event.preventDefault();
    updateGraphZoom(
      graphView.scale + (event.deltaY < 0 ? COMMUNITY_GRAPH_ZOOM_STEP : -COMMUNITY_GRAPH_ZOOM_STEP),
    );
  };

  const handleGraphTouchStart = (event: ReactTouchEvent<HTMLDivElement>) => {
    if (event.touches.length !== 2) {
      pinchZoomRef.current = null;
      return;
    }

    pinchZoomRef.current = {
      distance: getTouchDistance(event.touches[0], event.touches[1]),
      zoom: graphView.scale,
    };
  };

  const handleGraphTouchMove = (event: ReactTouchEvent<HTMLDivElement>) => {
    if (event.touches.length !== 2 || !pinchZoomRef.current) return;

    const nextDistance = getTouchDistance(event.touches[0], event.touches[1]);
    if (!Number.isFinite(nextDistance) || nextDistance <= 0) return;

    event.preventDefault();
    updateGraphZoom(pinchZoomRef.current.zoom * (nextDistance / pinchZoomRef.current.distance));
  };

  const handleGraphTouchEnd = (event: ReactTouchEvent<HTMLDivElement>) => {
    if (event.touches.length < 2) {
      pinchZoomRef.current = null;
    }
  };

  const handleCreateLogoChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    try {
      const optimizedLogo = await optimizeCommunityLogo(file);
      const uploadResponse = await apiUploadCommunityLogo({
        dataUrl: optimizedLogo.originalDataUrl,
        thumbDataUrl: optimizedLogo.thumbDataUrl,
      });
      if (uploadResponse.error || !uploadResponse.data) {
        throw new Error(communityErrorMessage(uploadResponse.error, "Не удалось загрузить логотип сообщества."));
      }
      setFormState((current) => ({
        ...current,
        logoUrl: uploadResponse.data?.logoUrl ?? null,
        logoThumbUrl: uploadResponse.data?.logoThumbUrl ?? uploadResponse.data?.logoUrl ?? null,
      }));
      setFormError(null);
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Не удалось загрузить логотип, попробуй другое изображение.");
    } finally {
      event.target.value = "";
    }
  };

  const handleEditLogoChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    try {
      const optimizedLogo = await optimizeCommunityLogo(file);
      const uploadResponse = await apiUploadCommunityLogo({
        dataUrl: optimizedLogo.originalDataUrl,
        thumbDataUrl: optimizedLogo.thumbDataUrl,
      });
      if (uploadResponse.error || !uploadResponse.data) {
        throw new Error(communityErrorMessage(uploadResponse.error, "Не удалось загрузить логотип сообщества."));
      }
      setEditFormState((current) => ({
        ...current,
        logoUrl: uploadResponse.data?.logoUrl ?? null,
        logoThumbUrl: uploadResponse.data?.logoThumbUrl ?? uploadResponse.data?.logoUrl ?? null,
      }));
      setEditFormError(null);
    } catch (error) {
      setEditFormError(error instanceof Error ? error.message : "Не удалось загрузить логотип, попробуй другое изображение.");
    } finally {
      event.target.value = "";
    }
  };

  const handleCreateCommunity = async (event: FormEvent) => {
    event.preventDefault();

    const name = formState.name.trim();
    const description = formState.description.trim();
    const city = formState.city.trim();
    const rules = formState.rules.trim();
    const focusTags = formState.focusTags
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean)
      .slice(0, 6);

    if (!name || !description || !city) {
      setFormError("Заполни название, описание и город сообщества.");
      return;
    }

    setCreatingCommunity(true);
    setFormError(null);

    const response = await apiCreateCommunity({
      name,
      logoUrl: formState.logoUrl,
      logoThumbUrl: formState.logoThumbUrl,
      visibility: formState.visibility,
      description,
      city,
      focusTags,
      minimumLevel: formState.minimumLevel,
      joinRule: formState.visibility === "CLOSED" ? "INVITE_ONLY" : formState.joinRule,
      rules:
        rules ||
        "Уважайте расписание, подтверждайте участие заранее и отмечайте любые изменения в ленте сообщества.",
      creator: buildCommunityActor(profile, "OWNER"),
    });

    setCreatingCommunity(false);

    if (response.error) {
      setFormError(
        communityErrorMessage(response.error, "Не удалось создать сообщество"),
      );
      return;
    }

    applyActionResponse(response.data);

    if (response.data?.community) {
      setFocusedCommunityId(response.data.community.id);
      setSelectedCommunityId(response.data.community.id);
    }

    setIsCreateOpen(false);
    setFormState(EMPTY_FORM);
    setAccessMessage(response.data?.message ?? "Сообщество создано и сохранено в базе.");
  };

  const handleUpdateCommunity = async (event: FormEvent) => {
    event.preventDefault();
    if (!selectedCommunity) return;

    const name = editFormState.name.trim();
    const description = editFormState.description.trim();
    const city = editFormState.city.trim();
    const rules = editFormState.rules.trim();
    const focusTags = parseCommunityFocusTags(editFormState.focusTags);

    if (!name || !description || !city) {
      setEditFormError("Заполни название, описание и город сообщества.");
      return;
    }

    setEditSubmitting(true);
    setEditFormError(null);

    const response = await apiUpdateCommunity(selectedCommunity.id, {
      name,
      logoUrl: editFormState.logoUrl,
      logoThumbUrl: editFormState.logoThumbUrl,
      visibility: editFormState.visibility,
      description,
      city,
      focusTags,
      minimumLevel: editFormState.minimumLevel,
      joinRule: editFormState.visibility === "CLOSED" ? "INVITE_ONLY" : editFormState.joinRule,
      rules:
        rules
        || "Уважайте расписание, подтверждайте участие заранее и отмечайте любые изменения в ленте сообщества.",
      actor: {
        ...currentMember,
        role: selectedCommunityMember?.role ?? currentMember.role,
      },
    });

    setEditSubmitting(false);

    if (response.error) {
      setEditFormError(
        communityErrorMessage(response.error, "Не удалось сохранить настройки сообщества"),
      );
      return;
    }

    applyActionResponse(response.data);

    if (response.data?.community) {
      setEditFormState(buildCommunityFormStateFromRecord(response.data.community));
    }

    setEditingCommunity(false);
    setAccessMessage(response.data?.message ?? "Настройки сообщества обновлены.");
  };

  const handleManageCommunityMember = async (
    member: CommunityMember,
    action: CommunityMemberAction,
  ) => {
    if (!selectedCommunity) return;

    const requestKey = `${action}:${member.id ?? member.phone ?? member.name}`;
    setManagingMemberKey(requestKey);
    setMemberActionError(null);

    const response = await apiManageCommunityMember(selectedCommunity.id, {
      action,
      actor: {
        ...currentMember,
        role: selectedCommunityMember?.role ?? currentMember.role,
      },
      member: {
        id: member.id,
        phone: member.phone,
        name: member.name,
        avatar: member.avatar,
        role: member.role,
        levelScore: member.levelScore,
        levelLabel: member.levelLabel,
      },
    });

    setManagingMemberKey(null);

    if (response.error) {
      setMemberActionError(
        communityErrorMessage(
          response.error,
          action === "BAN"
            ? "Не удалось забанить участника"
            : "Не удалось удалить участника",
        ),
      );
      return;
    }

    applyActionResponse(response.data);
    if (response.data?.community) {
      setEditFormState(buildCommunityFormStateFromRecord(response.data.community));
    }
    const isCurrentUser =
      (member.id && member.id === profileId)
      || Boolean(profilePhone && member.phone && member.phone === profilePhone);
    const removedCurrentUser = action === "REMOVE" && (
      isCurrentUser
      || Boolean(response.data?.community && !isCommunityMember(response.data.community, profileId, profilePhone))
    );
    if (removedCurrentUser && redirectToInviteCabinet()) {
      return;
    }
    setAccessMessage(response.data?.message ?? null);
  };

  const handleOpenCommunityHeaderMenu = useCallback(() => {
    if (canManageSelectedCommunity) {
      setActiveCommunityTab("SETTINGS");
      return;
    }

    setCommunityActionError(null);
    setIsCommunityActionsOpen(true);
  }, [canManageSelectedCommunity]);

  const handleOpenCommunityReport = useCallback(() => {
    setCommunityActionError(null);
    setCommunityReportError(null);
    setCommunityReportText("");
    setIsCommunityActionsOpen(false);
    setIsCommunityReportOpen(true);
  }, []);

  const handleLeaveSelectedCommunity = useCallback(async () => {
    if (!selectedCommunity) return;

    if (!selectedCommunityMember) {
      setCommunityActionError("Покинуть можно только то сообщество, в котором вы уже состоите.");
      return;
    }

    setCommunityLeaveSubmitting(true);
    setCommunityActionError(null);

    const response = await apiManageCommunityMember(selectedCommunity.id, {
      action: "REMOVE",
      actor: {
        ...currentMember,
        role: selectedCommunityMember.role,
      },
      member: {
        id: selectedCommunityMember.id,
        phone: selectedCommunityMember.phone,
        name: selectedCommunityMember.name,
        avatar: selectedCommunityMember.avatar,
        role: selectedCommunityMember.role,
        levelScore: selectedCommunityMember.levelScore,
        levelLabel: selectedCommunityMember.levelLabel,
      },
    });

    setCommunityLeaveSubmitting(false);

    if (response.error) {
      setCommunityActionError(
        communityErrorMessage(response.error, "Не удалось покинуть сообщество."),
      );
      return;
    }

    applyActionResponse(response.data);
    if (response.data?.community) {
      setEditFormState(buildCommunityFormStateFromRecord(response.data.community));
    }

    setIsCommunityLeaveConfirmOpen(false);
    setIsCommunityActionsOpen(false);

    const removedCurrentUser = Boolean(
      response.data?.community && !isCommunityMember(response.data.community, profileId, profilePhone),
    );
    if (removedCurrentUser && redirectToInviteCabinet()) {
      return;
    }

    setSelectedCommunityId(null);
    setAccessMessage(response.data?.message ?? `Вы покинули сообщество «${selectedCommunity.name}».`);
  }, [
    applyActionResponse,
    currentMember,
    profileId,
    profilePhone,
    redirectToInviteCabinet,
    selectedCommunity,
    selectedCommunityMember,
  ]);

  const handleSubmitCommunityReport = useCallback(async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!selectedCommunity) return;

    const text = communityReportText.trim();
    if (!text) {
      setCommunityReportError("Опишите, пожалуйста, причину жалобы.");
      return;
    }

    setCommunityReportSubmitting(true);
    setCommunityReportError(null);

    const reportMessage = [
      "Жалоба на сообщество",
      `Сообщество: ${selectedCommunity.name}`,
      `Community ID: ${selectedCommunity.id}`,
      `Роль отправителя: ${selectedCommunityMember?.role ?? "GUEST"}`,
      "",
      "Текст жалобы:",
      text,
    ].join("\n");

    const result = await apiCreateSupportDialogEvent({
      connector: COMMUNITY_SUPPORT_CONNECTOR,
      channel: COMMUNITY_SUPPORT_CHANNEL,
      direction: "INBOUND",
      authorType: "CLIENT",
      eventType: "COMMUNITY_REPORT",
      text: reportMessage,
      phone: profile.phone,
      primaryPhone: profile.phone,
      displayName: currentMember.name,
      clientName: currentMember.name,
      senderName: currentMember.name,
      userId: profile.id,
      clientId: profile.id,
      senderId: profile.id,
      channelUserId: profile.id,
      chatId: `lk:${profile.id || profile.phone || "guest"}`,
      externalThreadId: `lk:${profile.id || profile.phone || "guest"}:community-report:${selectedCommunity.id}`,
      authStatus: "AUTHORIZED",
      workflowState: "READY",
      metadata: {
        source: "lk_community_report",
        surface: "community_feed",
        communityId: selectedCommunity.id,
        communityName: selectedCommunity.name,
        reporterRole: selectedCommunityMember?.role ?? "GUEST",
      },
    });

    setCommunityReportSubmitting(false);

    if (result.error || !result.data) {
      setCommunityReportError(
        communityErrorMessage(result.error, "Не удалось отправить жалобу."),
      );
      return;
    }

    setIsCommunityReportOpen(false);
    setCommunityReportText("");
    setAccessMessage(`Жалоба на сообщество «${selectedCommunity.name}» отправлена.`);
  }, [
    communityReportText,
    currentMember.name,
    profile.id,
    profile.phone,
    selectedCommunity,
    selectedCommunityMember,
  ]);

  const handleFeedImageChange = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    try {
      const imageUrl = await readFileAsDataUrl(file);
      const image = await loadImageElement(imageUrl);
      setFeedImageNaturalSize({
        width: image.naturalWidth || image.width,
        height: image.naturalHeight || image.height,
      });
      setFeedImageEditor({
        source: imageUrl,
        zoom: 1,
        focalX: 50,
        focalY: 50,
      });
      setFeedFormState((current) => ({ ...current, imageUrl }));
    } catch {
      setFeedFormError("Не удалось загрузить изображение для поста.");
    }
  };

  const updateFeedImageFrame = useCallback((update: (current: FeedImageEditorState) => FeedImageEditorState) => {
    setFeedImageEditor((current) => {
      const next = update(current);
      return {
        ...next,
        zoom: clamp(1, next.zoom, 2.6),
        focalX: clamp(0, next.focalX, 100),
        focalY: clamp(0, next.focalY, 100),
      };
    });
  }, []);

  const handleFeedImageTouchStart = useCallback((event: ReactTouchEvent<HTMLDivElement>) => {
    if (!feedImageNaturalSize) return;

    if (event.touches.length === 1) {
      const touch = event.touches[0];
      feedImagePinchRef.current = null;
      feedImageDragRef.current = {
        touchX: touch.clientX,
        touchY: touch.clientY,
        focalX: feedImageEditor.focalX,
        focalY: feedImageEditor.focalY,
      };
      return;
    }

    if (event.touches.length === 2) {
      feedImageDragRef.current = null;
      feedImagePinchRef.current = {
        distance: getTouchDistance(event.touches[0], event.touches[1]),
        zoom: feedImageEditor.zoom,
      };
    }
  }, [feedImageEditor.focalX, feedImageEditor.focalY, feedImageEditor.zoom, feedImageNaturalSize]);

  const handleFeedImageTouchMove = useCallback((event: ReactTouchEvent<HTMLDivElement>) => {
    if (!feedImageNaturalSize) return;

    if (event.touches.length === 1 && feedImageDragRef.current) {
      const touch = event.touches[0];
      const deltaX = touch.clientX - feedImageDragRef.current.touchX;
      const deltaY = touch.clientY - feedImageDragRef.current.touchY;
      const cover = buildCoverImageStyle(
        feedImageNaturalSize.width,
        feedImageNaturalSize.height,
        COMMUNITY_NEWS_EDITOR_PREVIEW.width,
        COMMUNITY_NEWS_EDITOR_PREVIEW.height,
        feedImageEditor.zoom,
        feedImageDragRef.current.focalX,
        feedImageDragRef.current.focalY,
      );
      const movableWidth = COMMUNITY_NEWS_EDITOR_PREVIEW.width - cover.width;
      const movableHeight = COMMUNITY_NEWS_EDITOR_PREVIEW.height - cover.height;

      event.preventDefault();
      updateFeedImageFrame((current) => ({
        ...current,
        focalX: movableWidth === 0 ? current.focalX : ((cover.left + deltaX) / movableWidth) * 100,
        focalY: movableHeight === 0 ? current.focalY : ((cover.top + deltaY) / movableHeight) * 100,
      }));
      return;
    }

    if (event.touches.length === 2 && feedImagePinchRef.current) {
      const nextDistance = getTouchDistance(event.touches[0], event.touches[1]);
      if (!Number.isFinite(nextDistance) || nextDistance <= 0) return;

      event.preventDefault();
      updateFeedImageFrame((current) => ({
        ...current,
        zoom: feedImagePinchRef.current
          ? feedImagePinchRef.current.zoom * (nextDistance / feedImagePinchRef.current.distance)
          : current.zoom,
      }));
    }
  }, [feedImageEditor.zoom, feedImageNaturalSize, updateFeedImageFrame]);

  const handleFeedImageTouchEnd = useCallback((event: ReactTouchEvent<HTMLDivElement>) => {
    if (event.touches.length === 0) {
      feedImageDragRef.current = null;
      feedImagePinchRef.current = null;
      return;
    }

    if (event.touches.length === 1) {
      const touch = event.touches[0];
      feedImagePinchRef.current = null;
      feedImageDragRef.current = {
        touchX: touch.clientX,
        touchY: touch.clientY,
        focalX: feedImageEditor.focalX,
        focalY: feedImageEditor.focalY,
      };
    }
  }, [feedImageEditor.focalX, feedImageEditor.focalY]);

  const handleFeedKindChange = (kind: FeedFormState["kind"]) => {
    if (kind === "TOURNAMENT" && !canCreateTournamentPostInSelectedCommunity) {
      setFeedFormError("Посты типа «Турнир» доступны только модераторам и администраторам сообщества.");
      return;
    }

    setFeedFormError(null);
    setFeedFormState((current) => ({
      ...current,
      kind,
      relatedGameId: kind === "GAME" ? current.relatedGameId : "",
      relatedTournamentId: kind === "TOURNAMENT" ? current.relatedTournamentId : "",
    }));
  };

  const resetFeedComposer = () => {
    setFeedFormState(EMPTY_FEED_FORM);
    setFeedImageEditor(EMPTY_FEED_IMAGE_EDITOR);
    setFeedImageNaturalSize(null);
    setFeedTournamentOptionsError(null);
    setFeedFormError(null);
    setEditingFeedPostId(null);
  };

  const openFeedComposerForEdit = useCallback((post: CommunityPost) => {
    setFeedFormError(null);
    setFeedTournamentOptionsError(null);
    setEditingFeedPostId(post.id);
    setFeedFormState({
      kind: post.kind === "GAME" || post.kind === "TOURNAMENT" ? post.kind : "PHOTO",
      title: post.title,
      body: post.body,
      imageUrl: post.imageUrl,
      previewLabel: post.previewLabel ?? "",
      relatedGameId: post.relatedGameId ?? "",
      relatedTournamentId: post.relatedTournamentId ?? "",
    });
    setFeedImageEditor(EMPTY_FEED_IMAGE_EDITOR);
    setFeedImageNaturalSize(null);
    setIsFeedComposerOpen(true);
  }, []);

  const handleFeedGameChange = (gameId: string) => {
    const selectedGame = upcomingCreatedGames.find((game) => game.id === gameId);
    if (!selectedGame) {
      setFeedFormState((current) => ({ ...current, relatedGameId: gameId }));
      return;
    }

    setFeedFormState((current) => ({
      ...current,
      relatedGameId: gameId,
      title: "Приглашение в игру",
      body: buildGameBody(selectedGame),
      previewLabel: buildGamePreviewLabel(selectedGame),
    }));
  };

  const handleFeedTournamentChange = (tournamentId: string) => {
    const selectedTournamentOption = feedTournamentOptions.find(
      (option) => option.tournament.id === tournamentId,
    );
    if (!selectedTournamentOption) {
      setFeedFormState((current) => ({ ...current, relatedTournamentId: tournamentId }));
      return;
    }

    setFeedFormState((current) => ({
      ...current,
      relatedTournamentId: tournamentId,
      title: buildTournamentTitle(selectedTournamentOption.tournament),
      body: buildTournamentBody(selectedTournamentOption),
      previewLabel: buildTournamentPreviewLabel(selectedTournamentOption),
    }));
  };

  const handleCreateFeedPost = async (event: FormEvent) => {
    event.preventDefault();

    if (!selectedCommunity) return;
    if (!isCommunityMember(selectedCommunity, profileId, profilePhone)) {
      setFeedFormError("Публиковать посты могут только участники сообщества.");
      return;
    }
    if (feedFormState.kind === "TOURNAMENT" && !canCreateTournamentPostInSelectedCommunity) {
      setFeedFormError("Посты типа «Турнир» доступны только модераторам и администраторам сообщества.");
      return;
    }

    const title = feedFormState.title.trim();
    const body = feedFormState.body.trim();
    const previewLabel = feedFormState.previewLabel.trim();
    const selectedGame = upcomingCreatedGames.find((game) => game.id === feedFormState.relatedGameId) ?? null;
    const selectedTournamentOption = feedTournamentOptions.find(
      (option) => option.tournament.id === feedFormState.relatedTournamentId,
    ) ?? null;

    if (feedFormState.kind === "GAME" && !selectedGame) {
      setFeedFormError(
        upcomingCreatedGames.length === 0
          ? "У тебя пока нет предстоящих игр для публикации в ленте."
          : "Выбери предстоящую игру, которую нужно опубликовать в ленте.",
      );
      return;
    }

    if (feedFormState.kind === "TOURNAMENT" && !selectedTournamentOption) {
      setFeedFormError(
        feedTournamentOptionsLoading
          ? "Подождите, загружаем доступные турниры."
          : feedTournamentOptions.length === 0
            ? "Нет доступных турниров, где ты участник или исполнитель."
            : "Выбери турнир, который нужно опубликовать в ленте.",
      );
      return;
    }

    if (!title || !body) {
      setFeedFormError("Заполни заголовок и описание поста.");
      return;
    }

    setFeedSubmitting(true);
    setFeedFormError(null);

    let preparedImageUrl = feedFormState.imageUrl;
    if (feedFormState.kind === "PHOTO" && feedImageEditor.source) {
      try {
        preparedImageUrl = await renderFeedNewsImage(feedImageEditor.source, feedImageEditor);
      } catch {
        setFeedSubmitting(false);
        setFeedFormError("Не удалось подготовить фото для новости.");
        return;
      }
    }

    const payload = {
      member: {
        ...currentMember,
        role: selectedCommunityMember?.role ?? currentMember.role,
      },
      kind: feedFormState.kind,
      title,
      body,
      imageUrl: preparedImageUrl,
      previewLabel: previewLabel || null,
      ctaLabel:
        feedFormState.kind === "GAME"
          ? "Открыть игру"
          : feedFormState.kind === "TOURNAMENT"
            ? "Открыть турнир"
            : null,
      relatedGameId: selectedGame?.id ?? null,
      relatedTournamentId: selectedTournamentOption
        ? resolveCommunityTournamentLinkId(selectedTournamentOption.tournament)
        : null,
      details: selectedTournamentOption
        ? {
          ...buildTournamentPostDetails(selectedTournamentOption),
          communityName: selectedCommunity.name,
        }
        : null,
    };

    const response = editingFeedPostId
      ? await apiUpdateCommunityFeedPost(selectedCommunity.id, editingFeedPostId, payload)
      : await apiCreateCommunityFeedPost(selectedCommunity.id, payload);

    setFeedSubmitting(false);

    if (response.error || !response.data) {
      setFeedFormError(
        communityErrorMessage(
          response.error,
          editingFeedPostId
            ? "Не удалось сохранить изменения новости"
            : "Не удалось опубликовать пост сообщества",
        ),
      );
      return;
    }

    const nextPost = response.data;
    setFeedByCommunityId((current) => ({
      ...current,
      [selectedCommunity.id]: editingFeedPostId
        ? updateCommunityPostById(current[selectedCommunity.id] ?? [], editingFeedPostId, () => nextPost)
        : prependPost(current[selectedCommunity.id] ?? [], nextPost),
    }));
    markCommunityAsSeen(selectedCommunity.id, Math.max(Date.now(), nextPost.createdTs ?? 0));
    setDetailLoadedByCommunityId((current) => ({
      ...current,
      [selectedCommunity.id]: true,
    }));
    resetFeedComposer();
    setIsFeedComposerOpen(false);
  };

  const handleSendChatMessage = async (event: FormEvent) => {
    event.preventDefault();

    if (!selectedCommunity) return;
    if (!canChatInSelectedCommunity) {
      setChatError("Писать в чат могут только участники сообщества.");
      return;
    }

    const text = chatDraft.trim();
    if (isCurrentChatSending) {
      return;
    }

    if (!text) {
      setChatError("Напиши сообщение для чата.");
      return;
    }

    setChatSendingId(selectedCommunity.id);
    setChatError(null);

    const draftRevision = chatDraftRevisionRef.current;
    const binding = JSON.stringify([selectedCommunity.id, currentMember.id, text]);
    let request = chatRequestRef.current.get(binding);
    if (!request) {
      if (chatRequestRef.current.size >= 8) {
        setChatSendingId(null);
        setChatError("Сначала повтори отправку одного из сообщений с неподтверждённым результатом.");
        return;
      }
      request = { requestId: crypto.randomUUID() };
      chatRequestRef.current.set(binding, request);
    }
    const response = await apiCreateCommunityChatMessage(selectedCommunity.id, {
      requestId: request.requestId,
      member: currentMember,
      text,
    });

    setChatSendingId((current) => (current === selectedCommunity.id ? null : current));

    if (response.error || !response.data) {
      setChatError(
        communityErrorMessage(response.error, "Не удалось отправить сообщение в чат сообщества"),
      );
      return;
    }

    if (chatRequestRef.current.get(binding) === request) chatRequestRef.current.delete(binding);
    const sentMessage = response.data;
    setChatByCommunityId((current) => ({
      ...current,
      [selectedCommunity.id]: mergeCommunityChatMessages(current[selectedCommunity.id] ?? [], [sentMessage]),
    }));
    setChatLoadedByCommunityId((current) => ({
      ...current,
      [selectedCommunity.id]: true,
    }));
    chatScrollActionRef.current = {
      type: "bottom",
      communityId: selectedCommunity.id,
      behavior: "smooth",
    };
    if (chatDraftRevisionRef.current === draftRevision) {
      setChatDraft((current) => current.trim() === text ? "" : current);
    }
    setChatError(null);
  };

  const canPostInSelectedCommunity = selectedCommunity
    ? isCommunityMember(selectedCommunity, profileId, profilePhone)
    : false;
  const canCreateTournamentPostInSelectedCommunity = canCreateTournamentFeedPost(selectedCommunityMember?.role);

  useEffect(() => {
    if (!canCreateTournamentPostInSelectedCommunity) {
      setFeedFormState((current) => (
        current.kind === "TOURNAMENT"
          ? { ...current, kind: "PHOTO", relatedTournamentId: "" }
          : current
      ));
    }
  }, [canCreateTournamentPostInSelectedCommunity]);

  const warmFeedGameRecord = useCallback(async (gameId: string) => {
    const normalizedGameId = gameId.trim();
    if (!normalizedGameId) return;
    if (isCommunityPaymentRefGameId(normalizedGameId)) return;
    if (feedGameRecordById[normalizedGameId]) return;
    if (warmingGameRecordIdsRef.current.has(normalizedGameId)) return;

    warmingGameRecordIdsRef.current.add(normalizedGameId);

    try {
      const response = await apiFetchPadelGameRecord(normalizedGameId);
      const nextRecord = response.data;
      if (!nextRecord) return;

      setFeedGameRecordById((current) => ({
        ...current,
        [normalizedGameId]: mergeGameRecord(current[normalizedGameId], nextRecord),
      }));
    } finally {
      warmingGameRecordIdsRef.current.delete(normalizedGameId);
    }
  }, [feedGameRecordById]);

  const warmFeedTournamentStats = useCallback(async (tournamentId: string) => {
    const normalizedTournamentId = tournamentId.trim();
    if (!normalizedTournamentId) return;
    if (feedTournamentStatsById[normalizedTournamentId]) return;
    if (warmingTournamentStatIdsRef.current.has(normalizedTournamentId)) return;

    warmingTournamentStatIdsRef.current.add(normalizedTournamentId);
    const abortController = new AbortController();
    const timeoutId = window.setTimeout(() => {
      abortController.abort();
    }, COMMUNITY_TOURNAMENT_STATS_TIMEOUT_MS);

    try {
      const response = await apiFetchTournamentParticipants(normalizedTournamentId, {
        retries: 0,
        signal: abortController.signal,
      });
      if (response.error) return;

      const participants = extractTournamentBookings(response.data);
      const activeParticipants = participants.filter((participant) => !participant.isCancelled);
      setFeedTournamentStatsById((current) => ({
        ...current,
        [normalizedTournamentId]: {
          ...current[normalizedTournamentId],
          participantsCount: activeParticipants.length,
        },
      }));
    } finally {
      window.clearTimeout(timeoutId);
      warmingTournamentStatIdsRef.current.delete(normalizedTournamentId);
    }
  }, [feedTournamentStatsById]);

  const handlePlayCommunityGame = (game: Game, entry: FeedEntry) => {
    const gameId = resolveCommunityGameRecordId(entry.relatedGameId, game.id);
    if (!gameId) {
      onOpenGames();
      return;
    }

    void warmFeedGameRecord(gameId);

    if (
      game.isJoined
      || game.needsResult
      || game.hasConfirmedResult
      || game.hasPendingResult
      || game.isResultDisputed
      || game.isPastGame
    ) {
      onOpenGames({ gameId, openChat: false });
      return;
    }

    onOpenGames({ gameId, openChat: false });
  };

  const handleFeedFabAction = (action: FeedFabAction) => {
    setFeedFormError(null);

    if (action === "game") {
      window.location.href = appendCurrentAuthModeToNavigableUrl(GAME_FIND_PATH).toString();
      return;
    }

    if (action === "tournament") {
      onOpenTournaments();
      return;
    }

    resetFeedComposer();
    setFeedFormState({
      ...EMPTY_FEED_FORM,
      kind: "PHOTO",
    });
    setIsFeedComposerOpen(true);
  };

  const handleEditCommunityNews = useCallback((news: News) => {
    if (!selectedCommunity) return;

    const targetPost = (feedByCommunityId[selectedCommunity.id] ?? []).find((post) => post.id === news.id);
    if (!targetPost) {
      setAccessMessage("Не удалось найти исходную новость для редактирования.");
      return;
    }

    openFeedComposerForEdit(targetPost);
  }, [feedByCommunityId, openFeedComposerForEdit, selectedCommunity]);

  const handleOpenCommunityTournament = useCallback((tournament: Tournament, entry: FeedEntry) => {
    const publicUrl = tournament.publicUrl?.trim();
    if (publicUrl) {
      window.location.href = appendCurrentAuthModeToNavigableUrl(publicUrl).toString();
      return;
    }

    const tournamentId = (entry.relatedTournamentId ?? tournament.id ?? "").trim();
    if (tournamentId) {
      void warmFeedTournamentStats(tournamentId);
    }
    onOpenTournaments({
      tournamentId: tournamentId || null,
      date: tournament.date || null,
    });
  }, [onOpenTournaments, warmFeedTournamentStats]);

  const handleInvitePlayers = async () => {
    if (!selectedCommunity) return;

    const inviteLink = selectedCommunity.inviteLink?.trim();
    if (!inviteLink) {
      setAccessMessage("Ссылка приглашения пока недоступна в этом сообществе.");
      return;
    }

    const shareText = `Присоединяйся к сообществу «${selectedCommunity.name}»\n${inviteLink}`;

    try {
      if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
        await navigator.share({
          title: selectedCommunity.name,
          text: shareText,
          url: inviteLink,
        });
        return;
      }

      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(shareText);
        setAccessMessage("Ссылка приглашения скопирована.");
        return;
      }
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return;
      }
    }

    setAccessMessage(inviteLink);
  };
  const showCommunityGraph = typeof window !== "undefined" && window.location.hash === "#community-graph";
  const showFocusedCommunityCard = typeof window !== "undefined" && window.location.hash === "#community-focus";

  return (
    <>
      <div className="section communities-section">
        <div className="section-header communities-header">
          <span className="section-title communities-title">Сообщества</span>
          <button
            className="communities-more-button"
            type="button"
            onClick={handleCommunitiesHeaderClick}
            disabled={joinedCommunities.length === 0}
            aria-label="Открыть раздел сообществ"
          >
            <span aria-hidden="true">•••</span>
          </button>
        </div>

        <div
          ref={storiesScrollerRef}
          className="communities-stories-scroller"
          role="list"
          aria-label="Лента сообществ"
        >
          {joinedCommunities.map((community) => {
            const accessible = isCommunityAccessible(community, profileId, profilePhone);
            const isCurrent = selectedCommunityId === community.id || focusedCommunityId === community.id;
            const hasFreshActivity = communityUnreadStateById[community.id] ?? false;

            return (
              <button
                key={community.id}
                type="button"
                role="listitem"
                className={`community-story-card${isCurrent ? " is-current" : ""}${accessible ? "" : " is-locked"}${hasFreshActivity ? " has-events" : ""}`}
                onClick={() => handleCommunityStoryClick(community)}
                aria-label={accessible
                  ? `Открыть сообщество ${community.name}`
                  : `Сообщество ${community.name} доступно по приглашению`}
              >
                <div className="community-story-avatar-shell">
                  <CommunityStoryRing isHighlighted={hasFreshActivity} />
                  <div className="community-story-avatar-frame">
                    <div className="community-story-avatar">
                      {renderNodeFace(community, true)}
                    </div>
                  </div>
                  {community.isVerified ? (
                    <CommunityVerifiedBadge size="md" className="community-story-verified-badge" />
                  ) : null}
                </div>
                <span className="community-story-name" title={community.name}>{community.name}</span>
              </button>
            );
          })}

          <button
            type="button"
            role="listitem"
            className="community-story-card community-story-card--create"
            onClick={() => {
              setFormError(null);
              setFormState(EMPTY_FORM);
              setIsCreateOpen(true);
            }}
          >
            <div className="community-story-avatar-shell">
              <span className="community-story-create-ring" aria-hidden="true" />
              <div className="community-story-avatar-frame community-story-avatar-frame--create">
                <div className="community-story-avatar community-story-avatar--create">
                  <span className="community-story-create-plus">+</span>
                </div>
              </div>
            </div>
            <span className="community-story-name">Создать сообщество</span>
          </button>
        </div>

        {showCommunityGraph && (
          <div className="communities-graph-wrap">
            <div className="communities-graph">
              <div className="communities-graph-toolbar" role="group" aria-label="Масштаб графа сообществ">
                <button
                  type="button"
                  className="communities-graph-zoom-btn"
                  onClick={() => updateGraphZoom(graphView.scale - COMMUNITY_GRAPH_ZOOM_STEP)}
                  aria-label="Уменьшить граф"
                >
                  -
                </button>
                <button
                  type="button"
                  className="communities-graph-zoom-value"
                  onClick={() => setGraphZoomOverride(null)}
                  aria-label="Сбросить масштаб графа"
                >
                  {Math.round(graphView.scale * 100)}%
                </button>
                <button
                  type="button"
                  className="communities-graph-zoom-btn"
                  onClick={() => updateGraphZoom(graphView.scale + COMMUNITY_GRAPH_ZOOM_STEP)}
                  aria-label="Увеличить граф"
                >
                  +
                </button>
              </div>

              <div className="communities-graph-hint">pinch или ctrl+wheel</div>

              <div
                className="communities-graph-stage"
                ref={graphViewportRef}
                onWheel={handleGraphWheel}
                onTouchStart={handleGraphTouchStart}
                onTouchMove={handleGraphTouchMove}
                onTouchEnd={handleGraphTouchEnd}
                onTouchCancel={handleGraphTouchEnd}
              >
                <div
                  className="communities-graph-canvas"
                  style={{ "--community-graph-scale": graphView.scale } as CSSProperties}
                >
                  <div
                    className="communities-graph-layout"
                    style={{
                      "--community-graph-offset-x": `${graphView.offsetX}px`,
                      "--community-graph-offset-y": `${graphView.offsetY}px`,
                    } as CSSProperties}
                  >
                    <svg className="communities-edges" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
                      {graphEdges.map((edge) => (
                        <line
                          key={edge.id}
                          x1={edge.x1}
                          y1={edge.y1}
                          x2={edge.x2}
                          y2={edge.y2}
                          stroke={edge.stroke}
                          strokeWidth={edge.strokeWidth}
                          strokeOpacity={edge.opacity}
                          strokeLinecap="round"
                        />
                      ))}
                    </svg>

                    {graphNodes.map(({ community, x, y, size, isBase }) => {
                      const accessible = isCommunityAccessible(community, profileId, profilePhone);
                      const isFocused = focusedCommunityId === community.id;
                      const palette = getNodePalette(community.name);
                      return (
                        <button
                          key={community.id}
                          type="button"
                          className={`community-node${isBase ? " is-base" : " is-secondary"}${isFocused ? " is-focused" : ""}${accessible ? "" : " is-locked"}`}
                          style={{
                            left: `${x}%`,
                            top: `${y}%`,
                            width: `${size}px`,
                            height: `${size}px`,
                            "--community-glow": palette.glow,
                          } as CSSProperties}
                          onClick={() => handleCommunityNodeClick(community)}
                        >
                          {renderNodeFace(community)}
                          {community.isVerified ? (
                            <CommunityVerifiedBadge size="md" className="community-node-verified-badge" />
                          ) : null}
                          <span className="community-node-size">{community.memberCount}</span>
                          {community.visibility === "CLOSED" && !accessible && (
                            <span className="community-node-lock">Закрыто</span>
                          )}
                          <span className="community-node-name">{community.name}</span>
                        </button>
                      );
                    })}

                    <button
                      type="button"
                      className="community-node community-node-create"
                      style={{
                        left: `${COMMUNITY_GRAPH_CREATE_NODE.left}px`,
                        top: `${COMMUNITY_GRAPH_CREATE_NODE.top}px`,
                      }}
                      onClick={() => {
                        setFormError(null);
                        setFormState(EMPTY_FORM);
                        setIsCreateOpen(true);
                      }}
                    >
                      <span className="community-node-create-plus">+</span>
                      <span className="community-node-create-label">Создать</span>
                    </button>
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}

        {communitiesError && (
          <div className="communities-load-error">{communitiesError}</div>
        )}

        {accessMessage && (
          <div className="communities-access-note">
            <span>{accessMessage}</span>
            <button
              className="section-link"
              type="button"
              onClick={() => {
                setInviteError(null);
                setInviteValue("");
                setIsInviteOpen(true);
              }}
            >
              Вставить приглашение
            </button>
          </div>
        )}

        {showFocusedCommunityCard && (focusedCommunity ? (
          <div className="communities-focus-card">
            <div className={`communities-focus-hint${isFocusedCommunityHintOpen ? " is-open" : ""}`}>
              <button
                type="button"
                className="communities-focus-hint-trigger"
                aria-label={`Подробности сообщества ${focusedCommunity.name}`}
                aria-expanded={isFocusedCommunityHintOpen}
                onClick={() => setIsFocusedCommunityHintOpen((current) => !current)}
              >
                ?
              </button>
              <div className="communities-focus-hint-popover" role="tooltip">
                <div className="communities-focus-hint-section">
                  <span className="communities-focus-hint-label">Описание</span>
                  <strong>{focusedCommunity.description}</strong>
                </div>
                {focusedCommunity.focusTags.length > 0 ? (
                  <div className="communities-focus-hint-section">
                    <span className="communities-focus-hint-label">Теги</span>
                    <div className="communities-focus-hint-tags">
                      {focusedCommunity.focusTags.map((tag) => (
                        <span key={`${focusedCommunity.id}-hint-${tag}`} className="communities-focus-hint-tag">
                          {tag}
                        </span>
                      ))}
                    </div>
                  </div>
                ) : null}
                <div className="communities-focus-hint-section">
                  <span className="communities-focus-hint-label">Формат входа</span>
                  <strong>{getCommunityJoinRuleLabel(focusedCommunity.joinRule)}</strong>
                </div>
                <div className="communities-focus-hint-section">
                  <span className="communities-focus-hint-label">Правила</span>
                  <strong>{focusedCommunity.rules}</strong>
                </div>
              </div>
            </div>

            <button
              type="button"
              className={`communities-focus-summary${
                isCommunityAccessible(focusedCommunity, profileId, profilePhone)
                  ? " is-clickable"
                  : ""
              }`}
              onClick={() => handleFocusedCommunityInfoClick(focusedCommunity)}
              aria-label={
                isCommunityAccessible(focusedCommunity, profileId, profilePhone)
                  ? `Открыть сообщество ${focusedCommunity.name}`
                  : `Сообщество ${focusedCommunity.name} доступно только по приглашению`
              }
            >
              <div className="communities-focus-head">
                <div className="communities-focus-logo">
                  {renderNodeFace(focusedCommunity, true)}
                  {focusedCommunity.isVerified ? (
                    <CommunityVerifiedBadge size="md" className="communities-focus-verified-badge" />
                  ) : null}
                </div>
                <div className="communities-focus-copy">
                  <div className="communities-focus-title-row">
                    <h3 className="communities-focus-title">{focusedCommunity.name}</h3>
                    <span className={`communities-type-pill communities-type-pill--${focusedCommunity.visibility.toLowerCase()}`}>
                      {focusedCommunity.visibility === "OPEN" ? "Открытое" : "Закрытое"}
                    </span>
                  </div>
                  <div className="communities-focus-meta">
                    {focusedCommunity.city} • {focusedCommunity.memberCount} участников • вход от {focusedCommunity.minimumLevel}
                  </div>
                </div>
              </div>
            </button>

            {(focusedCommunity.visibility === "OPEN" && !isCommunityMember(focusedCommunity, profileId, profilePhone))
            || !isCommunityAccessible(focusedCommunity, profileId, profilePhone) ? (
              <div className="communities-focus-actions">
                {focusedCommunity.visibility === "OPEN" && !isCommunityMember(focusedCommunity, profileId, profilePhone) ? (
                <button
                  className="section-cta"
                  type="button"
                  onClick={() => void handleJoinOpenCommunity(focusedCommunity)}
                  disabled={joiningCommunityId === focusedCommunity.id}
                >
                  {focusedCommunity.joinRule === "MODERATED"
                    ? "Отправить заявку"
                    : joiningCommunityId === focusedCommunity.id
                      ? "Подключаем..."
                      : "Вступить"}
                  </button>
                ) : (
                  <button
                    className="section-cta"
                    type="button"
                    onClick={() => {
                      setInviteError(null);
                      setInviteValue("");
                      setIsInviteOpen(true);
                    }}
                  >
                    Войти по ссылке
                  </button>
                )}
              </div>
            ) : null}
          </div>
        ) : (
          <div className="communities-focus-card communities-empty-card">
            <div className="communities-empty-copy">
              Пока нет ни одного сообщества в базе. Центральный серый круг создает новое сообщество, а закрытые сообщества можно будет открыть по инвайт-ссылке.
            </div>
          </div>
        ))}
      </div>

      <Modal isOpen={!!eventJoin} onClose={() => setEventJoin(null)} title={eventJoin?.notice?.retentionMode === 'submitted-year-v1' ? 'Анкета участника сообщества' : 'Анкета участника мероприятия'}>
        {eventJoin && <EventRegistrationForm notice={eventJoin.notice || (eventJoin.community?.id !== EXHIBITION_COMMUNITY_ID ? parseEventNotice({policy:eventJoin.community?.typeSettings?.registrationPolicy,revision:eventJoin.community?.typeSettingsRevision}) : undefined)} onSubmit={handleEventRegistration} onCancel={() => setEventJoin(null)} />}
      </Modal>

      <Modal isOpen={isCreateOpen} onClose={() => setIsCreateOpen(false)} title="Создать сообщество">
        <form className="community-form" onSubmit={(event) => void handleCreateCommunity(event)}>
          {!CLUB_ON_SITE_BOOKING && (
            <div className="community-form-intro">
              При создании сообщество и рейтинг сразу сохраняются в базе, а лента стартует пустой.
            </div>
          )}

          {formError && <div className="community-form-error">{formError}</div>}

          {!CLUB_ON_SITE_BOOKING && (
            <div className="community-form-logo-row">
              <div className="community-form-logo-preview">
                {getCommunityFormLogoPreview(formState)
                  ? <img src={getCommunityFormLogoPreview(formState) ?? undefined} alt="Логотип сообщества" className="community-form-logo-image" />
                  : <span>Лого</span>}
              </div>
              <div className="community-form-logo-copy">
                <label className="form-label" htmlFor="community-logo">Логотип сообщества</label>
                <input
                  id="community-logo"
                  className="img-form-input"
                  type="file"
                  accept={COMMUNITY_LOGO_FILE_ACCEPT}
                  onChange={(event) => void handleCreateLogoChange(event)}
                />
                <label htmlFor="community-logo" className="section-link section-link--bold">Загрузить файл</label>
              </div>
            </div>
          )}

          <div className="form-group">
            <label className="form-label">Название</label>
            <input
              className="form-input"
              value={formState.name}
              onChange={(event) => setFormState((current) => ({ ...current, name: event.target.value }))}
              placeholder="Например, Weekend Mix"
            />
          </div>

          <div className="community-form-grid">
            <div className="form-group">
              <label className="form-label">Тип</label>
              <select
                className="form-input"
                value={formState.visibility}
                onChange={(event) => setFormState((current) => ({
                  ...current,
                  visibility: event.target.value as CommunityVisibility,
                  joinRule: event.target.value === "CLOSED" ? "INVITE_ONLY" : current.joinRule,
                }))}
              >
                <option value="OPEN">Открытое</option>
                <option value="CLOSED">Закрытое</option>
              </select>
            </div>

            <div className="form-group">
              <label className="form-label">Город</label>
              <input
                className="form-input"
                value={formState.city}
                readOnly={CLUB_ON_SITE_BOOKING}
                onChange={(event) => setFormState((current) => ({ ...current, city: event.target.value }))}
              />
            </div>
          </div>

          <div className="community-form-grid">
            <div className="form-group">
              <label className="form-label">Минимальный уровень</label>
              <select
                className="form-input"
                value={formState.minimumLevel}
                onChange={(event) => setFormState((current) => ({ ...current, minimumLevel: event.target.value }))}
              >
                {LEVEL_OPTIONS.map((level) => (
                  <option key={level} value={level}>{level}</option>
                ))}
              </select>
            </div>

            <div className="form-group">
              <label className="form-label">Формат вступления</label>
              <select
                className="form-input"
                value={formState.visibility === "CLOSED" ? "INVITE_ONLY" : formState.joinRule}
                onChange={(event) => setFormState((current) => ({
                  ...current,
                  joinRule: event.target.value as CommunityJoinRule,
                }))}
                disabled={formState.visibility === "CLOSED"}
              >
                <option value="INSTANT">Сразу</option>
                <option value="MODERATED" disabled={CLUB_ON_SITE_BOOKING}>После модерации</option>
                <option value="INVITE_ONLY">Только по приглашению</option>
              </select>
            </div>
          </div>

          <div className="form-group">
            <label className="form-label">Описание</label>
            <textarea
              className="form-input form-input-textarea"
              value={formState.description}
              onChange={(event) => setFormState((current) => ({ ...current, description: event.target.value }))}
              placeholder="Кто внутри, как часто играют и какой формат общения внутри сообщества."
            />
          </div>

          <div className="form-group">
            <label className="form-label">Фокус и теги</label>
            <input
              className="form-input"
              value={formState.focusTags}
              onChange={(event) => setFormState((current) => ({ ...current, focusTags: event.target.value }))}
              placeholder="Утро, миксы, спарринг, турнирная команда"
            />
          </div>

          <div className="form-group">
            <label className="form-label">Правила сообщества</label>
            <textarea
              className="form-input form-input-textarea"
              value={formState.rules}
              onChange={(event) => setFormState((current) => ({ ...current, rules: event.target.value }))}
              placeholder="Например: подтверждать участие не позднее чем за 6 часов."
            />
          </div>

          <div className="form-actions">
            <button type="button" className="btn-secondary" onClick={() => setIsCreateOpen(false)}>
              Отмена
            </button>
            <button type="submit" className="btn-primary" disabled={creatingCommunity}>
              {creatingCommunity ? "Создаем..." : "Создать"}
            </button>
          </div>
        </form>
      </Modal>

      <Modal isOpen={isInviteOpen} onClose={() => setIsInviteOpen(false)} title="Войти по приглашению">
        <form className="community-form" onSubmit={(event) => void handleInviteSubmit(event)}>
          <div className="community-form-intro">
            Для закрытых сообществ нужен инвайт. Вставь полную ссылку или только код приглашения.
          </div>

          {inviteError && <div className="community-form-error">{inviteError}</div>}

          <div className="form-group">
            <label className="form-label">Ссылка или код</label>
            <input
              className="form-input"
              value={inviteValue}
              onChange={(event) => setInviteValue(event.target.value)}
              placeholder="https://padlhub.ru/community_join?invite=..."
            />
          </div>

          <div className="form-actions">
            <button type="button" className="btn-secondary" onClick={() => setIsInviteOpen(false)}>
              Отмена
            </button>
            <button type="submit" className="btn-primary" disabled={inviteSubmitting}>
              {inviteSubmitting ? "Проверяем..." : "Войти"}
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        isOpen={isCommunityActionsOpen}
        onClose={() => {
          setIsCommunityActionsOpen(false);
          setCommunityActionError(null);
        }}
        title={selectedCommunity ? `Действия: ${selectedCommunity.name}` : "Действия"}
      >
        <div className="community-actions-sheet">
          <div className="community-form-intro">
            Выберите действие для сообщества.
          </div>

          {communityActionError && <div className="community-form-error">{communityActionError}</div>}

          <button
            type="button"
            className="community-actions-sheet-button community-actions-sheet-button--danger"
            onClick={() => {
              setCommunityActionError(null);
              setIsCommunityActionsOpen(false);
              setIsCommunityLeaveConfirmOpen(true);
            }}
            disabled={!canLeaveSelectedCommunity}
          >
            Покинуть сообщество
          </button>

          {!canLeaveSelectedCommunity && (
            <div className="community-actions-sheet-note">
              Покинуть сообщество можно после вступления.
            </div>
          )}

          <button
            type="button"
            className="community-actions-sheet-button"
            onClick={handleOpenCommunityReport}
          >
            Пожаловаться
          </button>
        </div>
      </Modal>

      <Modal
        isOpen={isCommunityLeaveConfirmOpen}
        onClose={() => {
          if (communityLeaveSubmitting) return;
          setIsCommunityLeaveConfirmOpen(false);
          setCommunityActionError(null);
        }}
        title="Покинуть сообщество"
      >
        <div className="community-actions-confirm">
          <div className="community-form-intro">
            {selectedCommunity
              ? `Точно выйти из сообщества «${selectedCommunity.name}»?`
              : "Точно выйти из сообщества?"}
          </div>

          {communityActionError && <div className="community-form-error">{communityActionError}</div>}

          <div className="form-actions">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setIsCommunityLeaveConfirmOpen(false);
                setCommunityActionError(null);
              }}
              disabled={communityLeaveSubmitting}
            >
              Отмена
            </button>
            <button
              type="button"
              className="btn-primary community-actions-confirm-button--danger"
              onClick={() => {
                void handleLeaveSelectedCommunity();
              }}
              disabled={communityLeaveSubmitting}
            >
              {communityLeaveSubmitting ? "Выходим..." : "Покинуть"}
            </button>
          </div>
        </div>
      </Modal>

      <Modal
        isOpen={isCommunityReportOpen}
        onClose={() => {
          if (communityReportSubmitting) return;
          setIsCommunityReportOpen(false);
          setCommunityReportError(null);
        }}
        title="Пожаловаться"
      >
        <form className="community-actions-report" onSubmit={(event) => void handleSubmitCommunityReport(event)}>
          <div className="community-form-intro">
            Опишите причину жалобы. Сообщение уйдёт в поддержку вместе с данными сообщества.
          </div>

          {communityReportError && <div className="community-form-error">{communityReportError}</div>}

          <div className="form-group">
            <label className="form-label" htmlFor="community-report-text">
              Текст жалобы
            </label>
            <textarea
              id="community-report-text"
              className="form-input form-input-textarea community-report-textarea"
              value={communityReportText}
              onChange={(event) => setCommunityReportText(event.target.value)}
              placeholder="Например: публикуют спам, оскорбления или вводят участников в заблуждение."
            />
          </div>

          <div className="form-actions">
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setIsCommunityReportOpen(false);
                setCommunityReportError(null);
              }}
              disabled={communityReportSubmitting}
            >
              Отмена
            </button>
            <button
              type="submit"
              className="btn-primary"
              disabled={communityReportSubmitting || !communityReportText.trim()}
            >
              {communityReportSubmitting ? "Отправляем..." : "Отправить"}
            </button>
          </div>
        </form>
      </Modal>

      <Modal
        isOpen={Boolean(selectedCommunity)}
        onClose={() => setSelectedCommunityId(null)}
        title={selectedCommunity?.name ?? "Сообщество"}
        variant="fullscreen"
        hideHeader={
          activeCommunityTab === "FEED"
          || activeCommunityTab === "CHAT"
          || activeCommunityTab === "RANKING"
        }
        bodyClassName={
          activeCommunityTab === "FEED"
          || activeCommunityTab === "CHAT"
          || activeCommunityTab === "RANKING"
            ? "modal-body--community-feed"
            : undefined
        }
      >
        {selectedCommunity && (
          <div className="community-detail">
            {activeCommunityTab !== "FEED" && activeCommunityTab !== "CHAT" && activeCommunityTab !== "RANKING" && (
              <>
                <div className="community-detail-head">
                  <div className="community-detail-logo">
                    {renderNodeFace(selectedCommunity)}
                    {selectedCommunity.isVerified ? (
                      <CommunityVerifiedBadge size="md" className="community-detail-verified-badge" />
                    ) : null}
                  </div>
                  <div className="community-detail-copy">
                    <div className="communities-focus-title-row">
                      <div className="community-detail-type">
                        <span className={`communities-type-pill communities-type-pill--${selectedCommunity.visibility.toLowerCase()}`}>
                          {selectedCommunity.visibility === "OPEN" ? "Открытое" : "Закрытое"}
                        </span>
                        <span className="community-detail-created">с {formatCommunityDate(selectedCommunity.createdAt)}</span>
                      </div>
                      <div className="community-detail-meta">
                        {selectedCommunity.city} • {selectedCommunity.memberCount} участников • вход от {selectedCommunity.minimumLevel}
                      </div>
                    </div>
                    <p className="communities-focus-description">{selectedCommunity.description}</p>
                  </div>
                </div>

                {!isCommunityMember(selectedCommunity, profileId, profilePhone) && selectedCommunity.visibility === "OPEN" && (
                  <button
                    className="section-cta"
                    type="button"
                    onClick={() => void handleJoinOpenCommunity(selectedCommunity)}
                    disabled={joiningCommunityId === selectedCommunity.id}
                    >
                      {selectedCommunity.joinRule === "MODERATED"
                        ? "Подать заявку в сообщество"
                        : joiningCommunityId === selectedCommunity.id
                          ? "Подключаем..."
                          : "Вступить в сообщество"}
                  </button>
                )}

                {detailError && (
                  <div className="community-form-error">{detailError}</div>
                )}

                <div className="community-detail-tabs" role="tablist" aria-label="Разделы сообщества">
                  {communityDetailTabs.map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={activeCommunityTab === tab.id}
                      className={`community-detail-tab${activeCommunityTab === tab.id ? " is-active" : ""}${tab.id === "SETTINGS" ? " is-icon" : ""}`}
                      onClick={() => setActiveCommunityTab(tab.id)}
                    >
                      {tab.id === "SETTINGS" ? (
                        <>
                          <svg viewBox="0 0 24 24" aria-hidden="true" className="community-detail-tab-icon">
                            <path
                              d="M10.25 2.75h3.5l.55 2.28c.54.18 1.05.39 1.54.66l2.05-1.14 2.47 2.47-1.14 2.05c.27.49.48 1 .66 1.54l2.28.55v3.5l-2.28.55a7.7 7.7 0 0 1-.66 1.54l1.14 2.05-2.47 2.47-2.05-1.14c-.49.27-1 .48-1.54.66l-.55 2.28h-3.5l-.55-2.28a7.7 7.7 0 0 1-1.54-.66l-2.05 1.14-2.47-2.47 1.14-2.05a7.7 7.7 0 0 1-.66-1.54l-2.28-.55v-3.5l2.28-.55c.18-.54.39-1.05.66-1.54L3.44 7.02l2.47-2.47 2.05 1.14c.49-.27 1-.48 1.54-.66zM12 8.75A3.25 3.25 0 1 0 12 15.25A3.25 3.25 0 1 0 12 8.75z"
                              fill="currentColor"
                            />
                          </svg>
                          <span className="community-visually-hidden">{tab.label}</span>
                        </>
                      ) : (
                        tab.label
                      )}
                    </button>
                  ))}
                </div>
              </>
            )}

            {selectedCommunity.communityType === 'CORPORATE' && selectedCommunity.typeSettings?.vivaSubscriptionId && isCommunityMember(selectedCommunity, profileId, profilePhone) && (
              <div className="community-ranking-box">
                <button type="button" className="community-ranking-filter-chip" onClick={() => setCommunitySubscriptionOpen(true)}>Специальная подписка сообщества</button>
                <BuySupscription isOpen={communitySubscriptionOpen} onClose={() => setCommunitySubscriptionOpen(false)} phone={profile.phone || ''} subscriptionId={selectedCommunity.typeSettings.vivaSubscriptionId} />
              </div>
            )}

            {selectedCommunity.communityType === 'EVENT' && activeCommunityTab === 'FEED' && <EventCommunityPanel key={selectedCommunity.id} community={selectedCommunity} onRegister={() => selectedCommunity.id === EXHIBITION_COMMUNITY_ID ? void handleJoinOpenCommunity(selectedCommunity) : setEventJoin({community:selectedCommunity})} />}

            {activeCommunityTab === "FEED" && (
              <>
                {detailError && (
                  <div className="community-form-error">{detailError}</div>
                )}

                {!isCommunityMember(selectedCommunity, profileId, profilePhone) && selectedCommunity.visibility === "OPEN" && (
                  <button
                    className="section-cta"
                    type="button"
                    onClick={() => void handleJoinOpenCommunity(selectedCommunity)}
                    disabled={joiningCommunityId === selectedCommunity.id}
                    >
                      {selectedCommunity.joinRule === "MODERATED"
                        ? "Подать заявку в сообщество"
                        : joiningCommunityId === selectedCommunity.id
                          ? "Подключаем..."
                          : "Вступить в сообщество"}
                  </button>
                )}

                <CommunityScreen
                  community={selectedCommunity}
                  entries={currentFeedEntries}
                  isLoading={detailLoadingId === selectedCommunity.id && currentFeed.length === 0}
                  hasMore={currentFeedHasMore}
                  isLoadingMore={isCurrentFeedLoadingMore}
                  canCreate={canPostInSelectedCommunity && !isFeedComposerOpen}
                  chatBadgeCount={currentChatUnreadBadgeCount}
                  onOpenGame={(game, entry) => {
                    void handlePlayCommunityGame(game, entry);
                  }}
                  onOpenGameChat={(game, entry) => {
                    const gameId = resolveCommunityGameRecordId(entry.relatedGameId, game.id);
                    if (gameId) {
                      void warmFeedGameRecord(gameId);
                      onOpenGames({ gameId, openChat: true });
                      return;
                    }
                    onOpenGames();
                  }}
                  onOpenTournament={(tournament, entry) => {
                    handleOpenCommunityTournament(tournament, entry);
                  }}
                  onOpenNews={() => {}}
                  onLoadNewsThread={(news) => handleLoadNewsThread(news)}
                  onPersistNewsReaction={(news, reaction) => handlePersistNewsReaction(news, reaction)}
                  onPersistNewsComment={(news, text) => handlePersistNewsComment(news, text)}
                  onEditNews={(news) => handleEditCommunityNews(news)}
                  onOpenUser={(user) => {
                    setAccessMessage(`Профиль ${user.name} скоро появится.`);
                  }}
                  onAddFriend={(user) => {
                    setAccessMessage(`Добавление ${user.name} в друзья скоро появится.`);
                  }}
                  onMessageUser={(user) => {
                    setAccessMessage(`Личные сообщения для ${user.name} скоро появятся.`);
                  }}
                  onLoadMore={() => {
                    void handleLoadMoreFeed();
                  }}
                  onFabAction={handleFeedFabAction}
                  onInvitePlayers={() => {
                    void handleInvitePlayers();
                  }}
                  onOpenMenu={handleOpenCommunityHeaderMenu}
                  onClose={() => setSelectedCommunityId(null)}
                  onSelectSectionNav={handleSelectCommunitySectionNav}
                  onSelectBottomNav={handleSelectCommunityBottomNav}
                />
              </>
            )}

            {activeCommunityTab === "CHAT" && (
              <CommunityChatScreen
                community={selectedCommunity}
                messages={currentChatMessages}
                isLoading={isCurrentChatLoading && currentChatMessages.length === 0}
                hasMore={currentChatHasMore}
                isLoadingMore={isCurrentChatLoadingMore}
                isSending={isCurrentChatSending}
                error={chatError}
                draft={chatDraft}
                canSend={canChatInSelectedCommunity}
                unreadCount={currentChatUnreadCount}
                unreadBadgeCount={currentChatUnreadBadgeCount}
                currentUserId={profileId}
                currentUserPhone={profilePhone}
                scrollRef={chatScrollRef}
                onScroll={handleCommunityChatScroll}
                onDraftChange={(value) => {
                  chatDraftRevisionRef.current += 1;
                  setChatDraft(value);
                  if (chatError) setChatError(null);
                }}
                onSubmit={handleSendChatMessage}
                onOpenMenu={handleOpenCommunityHeaderMenu}
                onClose={() => setSelectedCommunityId(null)}
                onSelectSectionNav={handleSelectCommunitySectionNav}
                onSelectBottomNav={handleSelectCommunityBottomNav}
                navActionSlot={canPostInSelectedCommunity && !isFeedComposerOpen ? (
                  <CommunityFab
                    variant="nav"
                    onAddPost={() => handleFeedFabAction("news")}
                    onScheduleGame={() => handleFeedFabAction("game")}
                    onInvitePlayers={() => {
                      void handleInvitePlayers();
                    }}
                  />
                ) : null}
                joinActionLabel={
                  !canChatInSelectedCommunity && selectedCommunity.visibility === "OPEN"
                    ? (selectedCommunity.joinRule === "MODERATED"
                      ? "Подать заявку в сообщество"
                      : joiningCommunityId === selectedCommunity.id
                        ? "Подключаем..."
                        : "Вступить в сообщество")
                    : null
                }
                isJoinActionLoading={joiningCommunityId === selectedCommunity.id}
                onJoinAction={
                  !canChatInSelectedCommunity && selectedCommunity.visibility === "OPEN"
                    ? () => {
                      void handleJoinOpenCommunity(selectedCommunity);
                    }
                    : null
                }
              />
            )}

            {activeCommunityTab === 'RANKING' && usesJumpRanking(selectedCommunity.id) && (
              <CommunityJumpRankingScreen
                key={`${selectedCommunity.id}:${profileId ?? ''}`}
                community={selectedCommunity}
                profileKey={profileId ?? ''}
                currentUserAvatar={profile.photo}
                chatBadgeCount={currentChatUnreadBadgeCount}
                onOpenMenu={handleOpenCommunityHeaderMenu}
                onClose={() => setSelectedCommunityId(null)}
                onSelectSectionNav={handleSelectCommunitySectionNav}
                onSelectBottomNav={handleSelectCommunityBottomNav}
                navActionSlot={canPostInSelectedCommunity && !isFeedComposerOpen ? (
                  <CommunityFab
                    variant="nav"
                    onAddPost={() => handleFeedFabAction("news")}
                    onScheduleGame={() => handleFeedFabAction("game")}
                    onInvitePlayers={() => { void handleInvitePlayers(); }}
                  />
                ) : null}
              />
            )}
            {activeCommunityTab === 'RANKING' && !usesJumpRanking(selectedCommunity.id) && selectedCommunity.communityType === 'EVENT' && <>
              <button type="button" className="btn-secondary" onClick={() => setActiveCommunityTab('FEED')}>К ленте мероприятия</button>
              <EventCommunityPanel key={selectedCommunity.id} community={selectedCommunity} onRegister={() => setEventJoin({community:selectedCommunity})} />
            </>}
            {activeCommunityTab === "RANKING" && !usesJumpRanking(selectedCommunity.id) && selectedCommunity.communityType !== 'EVENT' && (
              <CommunityRankingScreen
                community={selectedCommunity}
                divisions={showGenericLeagueTable ? leagueTables.map(table => ({ id: table.id, name: table.name })) : []}
                officialLeague={leagueRankingEnabled}
                latestMonthStartTs={leaguePointsEnabled ? currentMonthStartTs : undefined}
                onChangeMonth={leaguePointsEnabled ? start => {
                  setSelectedLeagueMonth(start === currentMonthStartTs ? null : { communityId: selectedCommunity.id, start });
                  setLeaguePeriodOverride({ communityId: selectedCommunity.id, period: "month" });
                } : undefined}
                activeDivision={leagueTable?.id ?? null}
                onChangeDivision={setActiveLeagueDivision}
                rows={currentRankingRows}
                activeType={activeRankingType}
                monthlyPoints={currentBackendRanking?.calculationVersion === POINTS_VERSION}
                activePeriod={activeRankingPeriod}
                monthStartTs={rankingMonthStartTs}
                gamesCount={currentRankingGamesCount}
                chatBadgeCount={currentChatUnreadBadgeCount}
                isLoading={isCurrentRankingLoading}
                error={rankingRefreshError ?? (!isCurrentRankingLoading && currentBackendRanking && !leagueTable
                  ? showOfficialLeagueTable ? "Итог Лиги ещё не подготовлен." : showGenericLeagueTable ? "Таблицы дивизионов ещё не подготовлены." : null
                  : null)}
                currentUserId={profileId}
                currentUserPhone={profilePhone}
                onChangeType={type => setRankingTypeOverride({ communityId: selectedCommunity.id, league: leagueRankingEnabled, type })}
                onChangePeriod={period => {
                  if (leagueRankingEnabled) {
                    setSelectedLeagueMonth(null);
                    setLeaguePeriodOverride({ communityId: selectedCommunity.id, period });
                  } else setOrdinaryPeriodOverride({ communityId: selectedCommunity.id, month: rankingMonthStartTs, period });
                }}
                onOpenRatingBreakdown={(row) => {
                  handleOpenRatingBreakdown(row);
                }}
                onOpenMenu={handleOpenCommunityHeaderMenu}
                onClose={() => setSelectedCommunityId(null)}
                onSelectSectionNav={handleSelectCommunitySectionNav}
                onSelectBottomNav={handleSelectCommunityBottomNav}
                navActionSlot={canPostInSelectedCommunity && !isFeedComposerOpen ? (
                  <CommunityFab
                    variant="nav"
                    onAddPost={() => handleFeedFabAction("news")}
                    onScheduleGame={() => handleFeedFabAction("game")}
                    onInvitePlayers={() => {
                      void handleInvitePlayers();
                    }}
                  />
                ) : null}
              />
            )}

            {activeCommunityTab === "TABLE" && (
              <CommunityTableScreen
                community={selectedCommunity}
                members={settingsMembers}
                currentUserId={profileId}
                currentUserPhone={profilePhone}
                chatBadgeCount={currentChatUnreadBadgeCount}
                onOpenMenu={handleOpenCommunityHeaderMenu}
                onClose={() => setSelectedCommunityId(null)}
                onSelectBottomNav={handleSelectCommunityBottomNav}
                navActionSlot={canPostInSelectedCommunity && !isFeedComposerOpen ? (
                  <CommunityFab
                    variant="nav"
                    onAddPost={() => handleFeedFabAction("news")}
                    onScheduleGame={() => handleFeedFabAction("game")}
                    onInvitePlayers={() => {
                      void handleInvitePlayers();
                    }}
                  />
                ) : null}
              />
            )}

            {activeCommunityTab === "SETTINGS" && canManageSelectedCommunity && (
              <section className="community-detail-section">
                <div className="community-detail-section-head">
                  <h3 className="community-detail-section-title">Настройки сообщества</h3>
                  <span className="community-detail-section-caption">Доступно админу сообщества</span>
                </div>
                <div className="community-settings-head">
                  <div className="community-detail-section-caption">
                    Можно менять параметры сообщества и управлять участниками без выхода из карточки.
                  </div>
                  {!editingCommunity && (
                    <button
                      type="button"
                      className="section-link section-link--bold"
                      onClick={() => {
                        setEditFormState(buildCommunityFormStateFromRecord(selectedCommunity));
                        setEditFormError(null);
                        setEditingCommunity(true);
                      }}
                    >
                      Редактировать
                    </button>
                  )}
                </div>

                {editingCommunity ? (
                  <form className="community-form community-settings-form" onSubmit={(event) => void handleUpdateCommunity(event)}>
                    {editFormError && <div className="community-form-error">{editFormError}</div>}

                    <div className="community-form-logo-row">
                      <div className="community-form-logo-preview">
                        {getCommunityFormLogoPreview(editFormState)
                          ? <img src={getCommunityFormLogoPreview(editFormState) ?? undefined} alt="Логотип сообщества" className="community-form-logo-image" />
                          : <span>Лого</span>}
                      </div>
                      <div className="community-form-logo-copy">
                        <label className="form-label" htmlFor="community-edit-logo">Логотип сообщества</label>
                        <input
                          id="community-edit-logo"
                          className="img-form-input"
                          type="file"
                          accept={COMMUNITY_LOGO_FILE_ACCEPT}
                          onChange={(event) => void handleEditLogoChange(event)}
                        />
                        <label htmlFor="community-edit-logo" className="section-link section-link--bold">Загрузить файл</label>
                      </div>
                    </div>

                    <div className="form-group">
                      <label className="form-label">Название</label>
                      <input
                        className="form-input"
                        value={editFormState.name}
                        onChange={(event) => setEditFormState((current) => ({ ...current, name: event.target.value }))}
                      />
                    </div>

                    <div className="community-form-grid">
                      <div className="form-group">
                        <label className="form-label">Тип</label>
                        <select
                          className="form-input"
                          value={editFormState.visibility}
                          onChange={(event) => setEditFormState((current) => ({
                            ...current,
                            visibility: event.target.value as CommunityVisibility,
                            joinRule: event.target.value === "CLOSED" ? "INVITE_ONLY" : current.joinRule,
                          }))}
                        >
                          <option value="OPEN">Открытое</option>
                          <option value="CLOSED">Закрытое</option>
                        </select>
                      </div>

                      <div className="form-group">
                        <label className="form-label">Город</label>
                        <input
                          className="form-input"
                          value={editFormState.city}
                          onChange={(event) => setEditFormState((current) => ({ ...current, city: event.target.value }))}
                        />
                      </div>
                    </div>

                    <div className="community-form-grid">
                      <div className="form-group">
                        <label className="form-label">Минимальный уровень</label>
                        <select
                          className="form-input"
                          value={editFormState.minimumLevel}
                          onChange={(event) => setEditFormState((current) => ({ ...current, minimumLevel: event.target.value }))}
                        >
                          {LEVEL_OPTIONS.map((level) => (
                            <option key={level} value={level}>{level}</option>
                          ))}
                        </select>
                      </div>

                      <div className="form-group">
                        <label className="form-label">Формат вступления</label>
                        <select
                          className="form-input"
                          value={editFormState.visibility === "CLOSED" ? "INVITE_ONLY" : editFormState.joinRule}
                          onChange={(event) => setEditFormState((current) => ({
                            ...current,
                            joinRule: event.target.value as CommunityJoinRule,
                          }))}
                          disabled={editFormState.visibility === "CLOSED"}
                        >
                          <option value="INSTANT">Сразу</option>
                          <option value="MODERATED" disabled={CLUB_ON_SITE_BOOKING}>После модерации</option>
                          <option value="INVITE_ONLY">Только по приглашению</option>
                        </select>
                      </div>
                    </div>

                    <div className="form-group">
                      <label className="form-label">Описание</label>
                      <textarea
                        className="form-input form-input-textarea"
                        value={editFormState.description}
                        onChange={(event) => setEditFormState((current) => ({ ...current, description: event.target.value }))}
                      />
                    </div>

                    <div className="form-group">
                      <label className="form-label">Фокус и теги</label>
                      <input
                        className="form-input"
                        value={editFormState.focusTags}
                        onChange={(event) => setEditFormState((current) => ({ ...current, focusTags: event.target.value }))}
                      />
                    </div>

                    <div className="form-group">
                      <label className="form-label">Правила сообщества</label>
                      <textarea
                        className="form-input form-input-textarea"
                        value={editFormState.rules}
                        onChange={(event) => setEditFormState((current) => ({ ...current, rules: event.target.value }))}
                      />
                    </div>

                    <div className="form-actions">
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => {
                          setEditFormState(buildCommunityFormStateFromRecord(selectedCommunity));
                          setEditFormError(null);
                          setEditingCommunity(false);
                        }}
                      >
                        Отмена
                      </button>
                      <button type="submit" className="btn-primary" disabled={editSubmitting}>
                        {editSubmitting ? "Сохраняем..." : "Сохранить"}
                      </button>
                    </div>
                  </form>
                ) : (
                  <div className="community-params">
                    <div className="community-param-row"><span>Твоя роль</span><strong>{selectedCommunityMember?.role === "OWNER" ? "Владелец" : "Администратор"}</strong></div>
                    <div className="community-param-row"><span>Город</span><strong>{selectedCommunity.city}</strong></div>
                    <div className="community-param-row"><span>Участников</span><strong>{selectedCommunity.memberCount}</strong></div>
                    <div className="community-param-row">
                      <span>Формат вступления</span>
                      <strong>
                        {selectedCommunity.joinRule === "INSTANT"
                          ? "Сразу"
                          : selectedCommunity.joinRule === "MODERATED"
                            ? "После модерации"
                            : "Только по приглашению"}
                      </strong>
                    </div>
                    <div className="community-param-row"><span>Минимальный уровень</span><strong>{selectedCommunity.minimumLevel}</strong></div>
                    <div className="community-param-row"><span>Правила</span><strong>{selectedCommunity.rules}</strong></div>
                    {selectedCommunity.focusTags.length > 0 && (
                      <div className="community-param-row"><span>Фокус</span><strong>{selectedCommunity.focusTags.join(", ")}</strong></div>
                    )}
                    {selectedCommunity.inviteLink && (
                      <div className="community-param-row"><span>Ссылка-приглашение</span><strong className="community-param-link">{selectedCommunity.inviteLink}</strong></div>
                    )}
                  </div>
                )}

                {manageableCommunities.length > 1 && (
                  <div className="community-sort-panel">
                    <div className="community-settings-members-head community-settings-members-head--sort">
                      <div>
                        <h4 className="community-detail-section-title">Порядок кружков</h4>
                        <div className="community-detail-section-caption">
                          Влияет на ленту сообществ под шапкой профиля.
                        </div>
                      </div>
                    </div>

                    <div className="community-sort-list">
                      {communities.map((community, index) => {
                        const isSelected = community.id === selectedCommunity.id;
                        return (
                          <div key={`sort-${community.id}`} className={`community-sort-row${isSelected ? " is-current" : ""}`}>
                            <div className="community-sort-main">
                              <div className="community-sort-preview">
                                {renderNodeFace(community, true)}
                                {community.isVerified ? (
                                  <CommunityVerifiedBadge size="sm" className="community-sort-verified-badge" />
                                ) : null}
                              </div>
                              <div className="community-sort-copy">
                                <div className="community-sort-name">{community.name}</div>
                                <div className="community-sort-meta">
                                  #{index + 1} • {community.memberCount} участников
                                </div>
                              </div>
                            </div>

                            <div className="community-sort-actions">
                              <button
                                type="button"
                                className="community-sort-action"
                                onClick={() => handleMoveCommunity(community.id, -1)}
                                disabled={index === 0}
                                aria-label={`Поднять ${community.name}`}
                              >
                                ↑
                              </button>
                              <button
                                type="button"
                                className="community-sort-action"
                                onClick={() => handleMoveCommunity(community.id, 1)}
                                disabled={index === communities.length - 1}
                                aria-label={`Опустить ${community.name}`}
                              >
                                ↓
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

                <div className="community-settings-members-head">
                  <div>
                    <h4 className="community-detail-section-title">Участники</h4>
                    <div className="community-detail-section-caption">Удаление исключает из сообщества, бан запрещает повторное вступление.</div>
                  </div>
                  <span className="community-members-count">{settingsMembers.length}</span>
                </div>

                {memberActionError && <div className="community-form-error">{memberActionError}</div>}

                <div className="community-members-list">
                  {settingsMembers.map((member) => {
                    const memberKey = member.id ?? member.phone ?? member.name;
                    const canManageMember = canManageCommunityMember(
                      selectedCommunityMember?.role,
                      member,
                      profileId,
                      profilePhone,
                    );
                    const isCurrentUser =
                      (member.id && member.id === profileId)
                      || Boolean(profilePhone && member.phone && member.phone === profilePhone);
                    const pendingRemove = managingMemberKey === `REMOVE:${memberKey}`;
                    const pendingBan = managingMemberKey === `BAN:${memberKey}`;

                    return (
                      <div key={`${selectedCommunity.id}-${memberKey}`} className="community-member-row">
                        <div className="community-member-main">
                          <div className="community-member-avatar">
                            {member.avatar
                              ? <AvatarImage src={member.avatar} alt={member.name} className="community-ranking-avatar-image" />
                              : getInitials(member.name)}
                          </div>
                          <div className="community-member-copy">
                            <div className="community-member-name-row">
                              <span className="community-member-name">{member.name}</span>
                              {isCurrentUser && <span className="community-ranking-you">Вы</span>}
                            </div>
                            <div className="community-member-meta">
                              {member.levelScore >= 1 ? `${member.levelLabel} • ${formatScoreDisplay(member.levelScore)}` : "—"} • {getCommunityRoleLabel(member.role)}
                            </div>
                          </div>
                        </div>

                        {canManageMember ? (
                          <div className="community-member-actions">
                            <button
                              type="button"
                              className="community-member-action"
                              onClick={() => void handleManageCommunityMember(member, "REMOVE")}
                              disabled={Boolean(managingMemberKey)}
                            >
                              {pendingRemove ? "Удаляем..." : "Удалить"}
                            </button>
                            <button
                              type="button"
                              className="community-member-action danger"
                              onClick={() => void handleManageCommunityMember(member, "BAN")}
                              disabled={Boolean(managingMemberKey)}
                            >
                              {pendingBan ? "Баним..." : "В бан"}
                            </button>
                          </div>
                        ) : (
                          <div className="community-member-role-tag">{member.role === "OWNER" ? "OWNER" : member.role}</div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </section>
            )}

          </div>
        )}
      </Modal>

      <Modal
        isOpen={Boolean(selectedCommunity) && isFeedComposerOpen}
        onClose={() => {
          setIsFeedComposerOpen(false);
          resetFeedComposer();
        }}
        title={editingFeedPostId ? "Редактировать пост" : "Новый пост"}
      >
        {selectedCommunity && (
          <form className="community-composer" onSubmit={(event) => void handleCreateFeedPost(event)}>
            <div className="community-detail-section-head">
              <h3 className="community-detail-section-title">
                {editingFeedPostId ? "Редактирование публикации" : "Публикация в ленту"}
              </h3>
              <span className="community-detail-section-caption">
                {editingFeedPostId ? "Изменения сохранятся в текущей новости" : "Сразу уходит в базу"}
              </span>
            </div>

            {feedFormError && <div className="community-form-error">{feedFormError}</div>}

            <div className="community-form-grid">
              <div className="form-group">
                <label className="form-label">Тип поста</label>
                <select
                  className="form-input"
                  value={feedFormState.kind}
                  onChange={(event) => handleFeedKindChange(event.target.value as FeedFormState["kind"])}
                  disabled={Boolean(editingFeedPostId)}
                >
                  <option value="PHOTO">Новость</option>
                  <option value="GAME">Игра</option>
                  {canCreateTournamentPostInSelectedCommunity && (
                    <option value="TOURNAMENT">Турнир</option>
                  )}
                </select>
              </div>

              {feedFormState.kind === "GAME" && (
                <div className="form-group">
                  <label className="form-label">Игра</label>
                  <select
                    className="form-input"
                    value={feedFormState.relatedGameId}
                    onChange={(event) => handleFeedGameChange(event.target.value)}
                    disabled={upcomingCreatedGames.length === 0}
                  >
                    <option value="">
                      {upcomingCreatedGames.length === 0 ? "Нет предстоящих игр" : "Выбери игру"}
                    </option>
                    {upcomingCreatedGames.map((game) => (
                      <option key={game.id} value={game.id}>
                        {formatGameOption(game)}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {feedFormState.kind === "TOURNAMENT" && (
                <div className="form-group">
                  <label className="form-label">Турнир</label>
                  <select
                    className="form-input"
                    value={feedFormState.relatedTournamentId}
                    onChange={(event) => handleFeedTournamentChange(event.target.value)}
                    disabled={feedTournamentOptionsLoading || feedTournamentOptions.length === 0}
                  >
                    <option value="">
                      {feedTournamentOptionsLoading
                        ? "Загружаем доступные турниры"
                        : feedTournamentOptions.length === 0
                          ? "Нет доступных турниров"
                          : "Выбери турнир"}
                    </option>
                    {feedTournamentOptions.map((option) => (
                      <option key={option.tournament.id} value={option.tournament.id}>
                        {formatTournamentOption(option)}
                      </option>
                    ))}
                  </select>
                  {feedTournamentOptionsError && (
                    <div className="community-form-error">{feedTournamentOptionsError}</div>
                  )}
                  {!feedTournamentOptionsLoading
                    && !feedTournamentOptionsError
                    && feedTournamentOptions.length === 0 && (
                      <div className="community-loading-note">
                        Не нашли доступных турниров, где ты записан как участник или назначен исполнителем.
                      </div>
                  )}
                </div>
              )}
            </div>

            <div className="form-group">
              <label className="form-label">Заголовок</label>
              <input
                className="form-input"
                value={feedFormState.title}
                onChange={(event) => setFeedFormState((current) => ({ ...current, title: event.target.value }))}
                placeholder="Например, Собираем четверку на вечер"
              />
            </div>

            <div className="form-group">
              <label className="form-label">Описание</label>
              <textarea
                className="form-input form-input-textarea"
                value={feedFormState.body}
                onChange={(event) => setFeedFormState((current) => ({ ...current, body: event.target.value }))}
                placeholder="Что происходит, когда играем и что нужно участникам."
              />
            </div>

            <div className="community-form-grid">
              <div className="form-group">
                <label className="form-label">Подпись превью</label>
                <input
                  className="form-input"
                  value={feedFormState.previewLabel}
                  onChange={(event) => setFeedFormState((current) => ({ ...current, previewLabel: event.target.value }))}
                  placeholder="Например, Матч сообщества"
                />
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="community-post-image">Добавить фото</label>
                <input
                  id="community-post-image"
                  className="img-form-input"
                  type="file"
                  accept="image/*"
                  onChange={(event) => void handleFeedImageChange(event)}
                />
                <label
                  className={`community-feed-image-trigger${feedFormState.imageUrl ? " is-selected" : ""}`}
                  htmlFor="community-post-image"
                >
                  <span className="community-feed-image-trigger-icon" aria-hidden="true">
                    {feedFormState.imageUrl ? "✓" : "+"}
                  </span>
                  <span className="community-feed-image-trigger-copy">
                    <span className="community-feed-image-trigger-title">
                      {feedFormState.imageUrl ? "Фото выбрано" : "Добавить фото"}
                    </span>
                    <span className="community-feed-image-trigger-caption">
                      {feedFormState.imageUrl
                        ? "Нажми, чтобы заменить изображение для поста."
                        : "Нажми, чтобы выбрать изображение для поста."}
                    </span>
                  </span>
                </label>
              </div>
            </div>

            {feedFormState.kind === "PHOTO" && feedImageEditor.source && (
              <div className="community-news-image-editor">
                <div className="community-detail-section-head">
                  <h3 className="community-detail-section-title">Кадр новости</h3>
                  <span className="community-detail-section-caption">
                    Настрой видимую область под формат новой карточки новости
                  </span>
                </div>

                <div className="community-news-image-editor-layout">
                  <div
                    ref={newsImagePreviewRef}
                    className="community-news-image-preview"
                    style={{
                      width: `${COMMUNITY_NEWS_EDITOR_PREVIEW.width}px`,
                      height: `${COMMUNITY_NEWS_EDITOR_PREVIEW.height}px`,
                    }}
                    onTouchStart={isMobileTouchEditor ? handleFeedImageTouchStart : undefined}
                    onTouchMove={isMobileTouchEditor ? handleFeedImageTouchMove : undefined}
                    onTouchEnd={isMobileTouchEditor ? handleFeedImageTouchEnd : undefined}
                    onTouchCancel={isMobileTouchEditor ? handleFeedImageTouchEnd : undefined}
                  >
                    {feedImageNaturalSize && (
                      <img
                        src={feedImageEditor.source}
                        alt="Превью новости"
                        className="community-news-image-preview-media"
                        style={(() => {
                          const cover = buildCoverImageStyle(
                            feedImageNaturalSize.width,
                            feedImageNaturalSize.height,
                            COMMUNITY_NEWS_EDITOR_PREVIEW.width,
                            COMMUNITY_NEWS_EDITOR_PREVIEW.height,
                            feedImageEditor.zoom,
                            feedImageEditor.focalX,
                            feedImageEditor.focalY,
                          );
                          return {
                            width: `${cover.width}px`,
                            height: `${cover.height}px`,
                            left: `${cover.left}px`,
                            top: `${cover.top}px`,
                          };
                        })()}
                      />
                    )}
                  </div>

                  <div className="community-news-image-controls">
                    {isMobileTouchEditor ? (
                      <div className="community-news-image-touch-hint">
                        <span>Перетяни изображение одним пальцем, чтобы передвинуть кадр.</span>
                        <span>Растяни или сожми двумя пальцами, чтобы изменить масштаб.</span>
                      </div>
                    ) : (
                      <>
                        <label className="form-label" htmlFor="community-news-image-zoom">Масштаб</label>
                        <input
                          id="community-news-image-zoom"
                          type="range"
                          min="1"
                          max="2.6"
                          step="0.01"
                          value={feedImageEditor.zoom}
                          onChange={(event) => setFeedImageEditor((current) => ({
                            ...current,
                            zoom: Number.parseFloat(event.target.value) || 1,
                          }))}
                        />

                        <label className="form-label" htmlFor="community-news-image-x">Горизонталь</label>
                        <input
                          id="community-news-image-x"
                          type="range"
                          min="0"
                          max="100"
                          step="1"
                          value={feedImageEditor.focalX}
                          onChange={(event) => setFeedImageEditor((current) => ({
                            ...current,
                            focalX: Number.parseInt(event.target.value, 10) || 50,
                          }))}
                        />

                        <label className="form-label" htmlFor="community-news-image-y">Вертикаль</label>
                        <input
                          id="community-news-image-y"
                          type="range"
                          min="0"
                          max="100"
                          step="1"
                          value={feedImageEditor.focalY}
                          onChange={(event) => setFeedImageEditor((current) => ({
                            ...current,
                            focalY: Number.parseInt(event.target.value, 10) || 50,
                          }))}
                        />
                      </>
                    )}

                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => setFeedImageEditor((current) => ({
                        ...current,
                        zoom: 1,
                        focalX: 50,
                        focalY: 50,
                      }))}
                    >
                      Сбросить кадр
                    </button>
                  </div>
                </div>
              </div>
            )}

            <div className="form-actions">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  if (editingFeedPostId) {
                    setIsFeedComposerOpen(false);
                    resetFeedComposer();
                    return;
                  }

                  resetFeedComposer();
                }}
              >
                {editingFeedPostId ? "Отмена" : "Очистить"}
              </button>
              <button type="submit" className="btn-primary" disabled={feedSubmitting}>
                {feedSubmitting
                  ? editingFeedPostId
                    ? "Сохраняем..."
                    : "Публикуем..."
                  : editingFeedPostId
                    ? "Сохранить"
                    : "Опубликовать"}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </>
  );
}
