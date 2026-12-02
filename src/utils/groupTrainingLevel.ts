import { request } from "./apiClient";

const configuredOrigin = String(import.meta.env.VITE_LK_LEVEL_GROUP_LOCAL_ORIGIN || "");
export const groupTrainingLevelOrigin = /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(configuredOrigin)
  ? configuredOrigin : null;
export const groupTrainingLevelWriterEnabled = Boolean(groupTrainingLevelOrigin)
  || import.meta.env.VITE_LK_LEVEL_GROUP_WRITER_ENABLED === "true";
export const groupTrainingLevelPath = "/lk/level-group-bookings";

type LevelRange = { minLevel: number; maxLevel: number };
export type GroupTrainingLevelDisplay = { range: LevelRange | null; blockedReason: string | null };

const unavailable = "Не удалось проверить допуск к тренировке. Повторите попытку позже.";
const isRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);
const isLevelRange = (value: unknown): value is LevelRange =>
  isRecord(value) && typeof value.minLevel === "number" && typeof value.maxLevel === "number"
  && Number.isFinite(value.minLevel) && Number.isFinite(value.maxLevel) && value.minLevel <= value.maxLevel;

export async function fetchGroupTrainingLevel(exerciseId: string, signal: AbortSignal): Promise<GroupTrainingLevelDisplay> {
  if (!groupTrainingLevelOrigin) return { range: null, blockedReason: unavailable };
  const result = await request<unknown>(groupTrainingLevelPath, {
    baseUrl: groupTrainingLevelOrigin, method: "POST", auth: true, signal, retries: 0,
    body: JSON.stringify({ action: "check", exerciseId }),
  });
  const reply = result.error?.raw ?? result.data;
  if (!isRecord(reply)) return { range: null, blockedReason: unavailable };
  const range = isLevelRange(reply.range) ? reply.range : null;
  if (result.status === 200 && !result.error && reply.allowed === true && (range || reply.range === null)) {
    return { range, blockedReason: null };
  }
  const reason = typeof reply.message === "string" && reply.message ? reply.message : unavailable;
  return { range, blockedReason: reason };
}
