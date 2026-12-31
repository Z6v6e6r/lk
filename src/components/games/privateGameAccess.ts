import type { PadelGameRecord } from "../../utils/apiClient";

export const privateGameNotice = "В приватной игре обычные подписки не действуют. Условия Резидентства сохраняются.";

export function restrictPrivateJoin(game?: Pick<PadelGameRecord, "settings" | "gameAccessV1"> | null) {
  // Existing games have no server-issued marker, including games scheduled after rollout.
  return Boolean(game?.gameAccessV1 && game.settings?.isPrivate === true);
}

export function gameSubscriptions<T extends { residencyGameCandidate?: boolean }>(
  options: T[], restricted: boolean,
): T[] {
  return restricted ? options.filter(option => option.residencyGameCandidate === true) : options;
}
