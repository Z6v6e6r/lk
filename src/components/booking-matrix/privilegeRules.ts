import type { PaymentContext, Privileges } from './paymentMatrix.ts';

export const SUBSCRIPTION_PLANS = [
  { id: 'friendship', name: 'Дружба', description: '30 дней · 30 занятий · 1 час игры в день · только своя ¼ · до 8 активных записей. Сверх часа и после лимита — скидка 30% на игру, 50% на групповые и турниры, кроме ПРО.' },
  { id: 'friendship-2', name: 'Дружба 2.0', description: '30 дней · 30 занятий · 2 часа игры в день · своя ¼ · до 8 активных записей. Входит турнир «Время на друзей». Скидки 30% на игру и 50% на групповые и турниры, кроме ПРО.' },
  { id: 'ra', name: 'РА', description: '30 дней · 30 занятий · 1 занятие в день: игра до 1 часа, групповая тренировка или турнир · до 8 активных записей. Скидки 30% и 50% после лимита. ПРО не входит.' },
] as const;

export const DAILY_USAGE = [
  { id: 'none', name: 'Ничего', gameMinutes: 0, events: 0 },
  { id: 'game-hour', name: 'Игра · 1 час', gameMinutes: 60, events: 0 },
  { id: 'game-two-hours', name: 'Игра · 2 часа', gameMinutes: 120, events: 0 },
  { id: 'training', name: 'Групповая тренировка', gameMinutes: 0, events: 1 },
  { id: 'tournament', name: 'Турнир', gameMinutes: 0, events: 1 },
  { id: 'two-events', name: 'Две тренировки / турнира', gameMinutes: 0, events: 2 },
  { id: 'game-hour-event', name: 'Игра 1 час + тренировка / турнир', gameMinutes: 60, events: 1 },
  { id: 'game-two-hours-event', name: 'Игра 2 часа + тренировка / турнир', gameMinutes: 120, events: 1 },
  { id: 'pro', name: 'ПРО', gameMinutes: 0, events: 1, pro: true },
  { id: 'game-hour-pro', name: 'Игра 1 час + ПРО', gameMinutes: 60, events: 1, pro: true },
  { id: 'game-two-hours-pro', name: 'Игра 2 часа + ПРО', gameMinutes: 120, events: 1, pro: true },
  { id: 'event-pro', name: 'Тренировка / турнир + ПРО', gameMinutes: 0, events: 2, pro: true },
] as const;
export type DailyUsage = typeof DAILY_USAGE[number]['id'];

export function dailyAllowanceSummary(profile: Privileges, context: Partial<PaymentContext>) {
  if (!profile.subscription && !context.boost) return null;
  const eventCount = (count: number) => `${count} ${count === 1 ? 'занятие' : count >= 2 && count <= 4 ? 'занятия' : 'занятий'}`;
  const fallback = context.dailyQuota === 'used' ? context.subscriptionPlan === 'friendship-2' ? 'game-two-hours' : 'game-hour' : 'none';
  const usage = DAILY_USAGE.find(value => value.id === (context.dailyUsage && context.dailyUsage !== 'none' ? context.dailyUsage : fallback)) || DAILY_USAGE[0];
  const used = usage.name === 'Ничего' ? 'ничего' : usage.name;
  if (context.activeLimitExceeded) return `Сегодня: ${used}. Больше 8 активных записей — бесплатный лимит недоступен, сохраняются применимые скидки.`;
  if (!context.boost) {
    const minutes = context.dailyQuota === 'used' ? 0 : context.subscriptionPlan === 'friendship-2' ? 120 : 60;
    return `Сегодня: ${used}. Бесплатный лимит: ${minutes} мин игры${context.subscriptionPlan === 'ra' ? ` или ${minutes ? 1 : 0} групповая тренировка / турнир` : ''}.`;
  }
  if (profile.subscription && context.subscriptionPlan === 'friendship-2') return `Сегодня: ${used}. Осталось ${Math.max(0, 120 - usage.gameMinutes)} мин игры и ${eventCount(Math.max(0, 1 - usage.events - (context.proQuotaUsed && !('pro' in usage) ? 1 : 0)))} (тренировка / турнир / ПРО).`;
  const slots = profile.subscription ? 2 : 1;
  const remaining = Math.max(0, slots - usage.events - usage.gameMinutes / 60 - (context.proQuotaUsed && !('pro' in usage) ? 1 : 0));
  return `Сегодня: ${used}. Осталось ${remaining * 60} мин игры или ${eventCount(Math.floor(remaining))} (тренировка / турнир). Это общий лимит, варианты не складываются.`;
}
