// LEVEL-00 v1.1 uses CUP padel-rating-grade-v1. These bounds validate stored and
// submitted rules; the canonical player value and comparison remain in CUP.
const levelGameBounds = {
  D: [1, 2], 'D+': [2, 3], C: [3, 3.5], 'C+': [3.5, 4], B: [4, 4.7], 'B+': [4.7, 5.5], A: [5.5, 7],
};
const levelGameRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const levelGameNumber = value => typeof value === 'number' && Number.isFinite(value)
  && value >= 1 && value <= 7 && Number(value.toFixed(5)) === value;
function levelGameExplicit(value) {
  if (value === null) return { rule: null };
  if (!levelGameRecord(value) || Object.keys(value).sort().join(',') !== 'maxLevel,minLevel,schemaVersion'
    || value.schemaVersion !== 1 || !levelGameNumber(value.minLevel) || !levelGameNumber(value.maxLevel)
    || value.minLevel > value.maxLevel) return null;
  return { rule: { schemaVersion: 1, minLevel: value.minLevel, maxLevel: value.maxLevel } };
}
function levelGameLegacyBound(value, index) {
  if (typeof value === 'number') return levelGameNumber(value) ? value : null;
  if (typeof value !== 'string') return null;
  const text = value.trim().toUpperCase();
  if (Object.hasOwn(levelGameBounds, text)) return levelGameBounds[text][index];
  if (!/^\d+(?:\.\d{1,5})?$/.test(text)) return null;
  const numeric = Number(text);
  return levelGameNumber(numeric) ? numeric : null;
}
function levelGameReadRule(settings) {
  if (settings != null && !levelGameRecord(settings)) return null;
  if (settings && Object.hasOwn(settings, 'levelRestriction')) return levelGameExplicit(settings.levelRestriction);
  const min = settings?.minRating;
  const max = settings?.maxRating;
  if ((min == null || min === '') && (max == null || max === '')) return { rule: null };
  const minLevel = levelGameLegacyBound(min, 0);
  const maxLevel = levelGameLegacyBound(max, 1);
  return minLevel !== null && maxLevel !== null && minLevel <= maxLevel
    ? { rule: { schemaVersion: 1, minLevel, maxLevel } } : null;
}
function levelGameMode() {
  const value = typeof env === 'undefined' ? 'off' : env.get('LK_GAME_LEVEL_MODE') || 'off';
  return ['off', 'shadow', 'enforce'].includes(value) ? value : 'invalid';
}
