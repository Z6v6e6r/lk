const levelGameArray = value => Array.isArray(value) ? value : [];
const levelGameInvitationId = value => typeof value === 'string'
  && /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)
  ? value.toLowerCase() : null;

function levelGameInvitationRead(envValue, input, authorization) {
  const origin = envValue('PADLHUB_PLATFORM_INTERNAL_API_BASE_URL')?.replace(/\/+$/, '');
  const token = envValue('PADLHUB_LEGACY_ROSTER_TOKEN');
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}(?:\/[^\s?#]*)?$/.test(origin ?? '')
    || origin.includes('@') || !token || token.length < 32 || !levelGameBindingId(input.requestId)) return null;
  const { tenantKey, gameId, clientId, invitationId, reservationId } = input;
  const url = `${origin}/${encodeURIComponent(tenantKey)}/legacy-games/${encodeURIComponent(gameId)}/roster-commands`;
  return { url, headers: { Authorization: authorization, 'Content-Type': 'application/json',
    'X-Phub-Legacy-Roster-Token': token, 'Idempotency-Key': 'level-invite:' + input.requestId },
    payload: { command: 'READ_OWN_GAME_ADMISSION', clientId, ...(reservationId ? { reservationId } : { invitationId }) } };
}

function levelGameInvitationResult(result, input) {
  return result?.tenantKey === input.tenantKey && result?.legacyGameId === input.gameId
    && result.clientId === input.clientId && result.invitationId === (input.invitationId ?? null)
    && result.reservationId === (input.reservationId ?? null) && typeof result.valid === 'boolean'
    ? result.valid : null;
}

// LK1 stores Viva phone invitations in lk_games.invitedPhones.
function levelGamePhone(value) {
  if (!['string', 'number'].includes(typeof value)) return null;
  const phone = String(value).replace(/[^\d]/g, '');
  if (/^\d{10}$/.test(phone)) return '7' + phone;
  if (/^8\d{10}$/.test(phone)) return '7' + phone.slice(1);
  return /^7\d{10}$/.test(phone) ? phone : null;
}

function levelGameVisible(game) {
  return game?.archived !== true && !/DRAFT|PENDING|CANCEL|ARCHIVE/i.test(String(game?.status ?? ''))
    && game?.payment?.paid !== false;
}

function levelGameCanView(game, actor, privateAuthority) {
  if (game.settings != null && !levelGameRecord(game.settings)) return false;
  const visibility = game.settings?.isPrivate;
  if (visibility != null && typeof visibility !== 'boolean') return false;
  if (visibility !== true) return true;
  if (!privateAuthority) return false;
  const active = row => !/CANCEL|DECLIN|FAIL|ERROR|EXPIRE|REFUND|REJECT|VOID|CLOSE|ARCHIVE|LEFT|REMOV|RELEASE/i
    .test(String(row?.status ?? ''));
  const people = [game.organizer, ...levelGameArray(game.participants).filter(active),
    ...levelGameArray(game.waitlist).filter(active)].filter(levelGameRecord);
  const personId = row => row.id ?? row.clientId;
  const personPhone = row => levelGamePhone(row.phoneNorm ?? row.phone);
  // An explicit, different ID on the same phone is an identity conflict.
  if (people.some(row => personPhone(row) === actor.phone
    && personId(row) != null && personId(row) !== actor.clientId)) return false;
  return people.some(row => personId(row) === actor.clientId || (personId(row) == null && personPhone(row) === actor.phone))
    || levelGameArray(game.invitedPhones).some(phone => levelGamePhone(phone) === actor.phone);
}
