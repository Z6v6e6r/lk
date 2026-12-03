const id = /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const fields = ["targetKind", "slotId", "stationId", "roomId", "masterServiceId",
  "subServiceIds", "startsAt", "durationMinutes", "shareCount"];

export function residencyCreateSelection(row, request = false) {
  if (!row || typeof row !== "object" || Array.isArray(row) || row.targetKind !== "NEW_GAME"
    || (request && Object.keys(row).some(key => !fields.includes(key)))
    || typeof row.slotId !== "string" || !/^[A-Za-z0-9._:-]{1,200}$/.test(row.slotId)
    || ![row.stationId, row.roomId, row.masterServiceId].every(value => typeof value === "string" && id.test(value))
    || !Array.isArray(row.subServiceIds) || row.subServiceIds.length < 1 || row.subServiceIds.length > 20
    || !row.subServiceIds.every(value => typeof value === "string" && id.test(value))
    || new Set(row.subServiceIds.map(value => value.toLowerCase())).size !== row.subServiceIds.length
    || ![60, 90, 120].includes(row.durationMinutes) || ![2, 4].includes(row.shareCount)
    || typeof row.startsAt !== "string" || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:00\+03:00$/.test(row.startsAt)) return null;
  const startsAt = Date.parse(row.startsAt);
  if (!Number.isFinite(startsAt) || new Date(startsAt + 3 * 3600000).toISOString().slice(0, 19) !== row.startsAt.slice(0, 19)) return null;
  return { targetKind: row.targetKind, slotId: row.slotId, stationId: row.stationId, roomId: row.roomId,
    masterServiceId: row.masterServiceId, subServiceIds: [...row.subServiceIds].sort(), startsAt: row.startsAt,
    durationMinutes: row.durationMinutes, shareCount: row.shareCount };
}
