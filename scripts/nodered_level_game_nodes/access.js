const levelGameArray = value => Array.isArray(value) ? value : [];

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
