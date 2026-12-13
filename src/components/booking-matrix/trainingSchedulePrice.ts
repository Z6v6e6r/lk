import type { GroupTrainingSummary } from '../../utils/groupScheduleModel.ts';
import { findTournamentSkinPriceLabel } from '../../utils/tournamentCustomPricing.ts';
import { formatRubles } from './paymentMatrix.ts';

// The exercise list reports price in rubles, as on the game + trainer card.
// This is display-only. The checkout still requires a separate event tariff.
export function trainingSchedulePrice({ id, raw }: Pick<GroupTrainingSummary, 'id' | 'raw'>): string | null {
  if (!id || (raw.id ?? raw.exerciseId ?? raw.uuid) !== id || findTournamentSkinPriceLabel(raw)) return null;
  if ([raw.currency, raw.currencyCode].some(value => value != null && value !== 'RUB')) return null;
  const price = raw.price;
  const minor = raw.priceMinor;
  if (minor != null && (typeof minor !== 'number' || !Number.isSafeInteger(minor) || minor <= 0)) return null;
  const rubles = price ?? (typeof minor === 'number' ? minor / 100 : null);
  if (typeof rubles !== 'number' || rubles <= 0 || !Number.isSafeInteger(Math.round(rubles * 100))
    || Math.round(rubles * 100) / 100 !== rubles || (minor != null && minor !== Math.round(rubles * 100))) return null;
  if ([raw.amount, raw.targetAmount].some(value => value != null && value !== rubles)) return null;
  return `${formatRubles(rubles).replace(/\u00a0/g, ' ')} · льготы при записи`;
}
