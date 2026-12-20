import { BookingSkin } from './BookingSkin';
import type { ScheduleState } from './scheduleState';

type Props = {
  state: ScheduleState;
  onSchedule: () => void;
  onRetry: () => void;
};

// The schedule state from booking-preview/screen.tsx, with host callbacks.
export function MatrixScheduleState({ state, onSchedule, onRetry }: Props) {
  return <section data-matrix-route="SCHEDULE" className="matrix-state" aria-busy={state === 'loading'}>
    <BookingSkin />
    <h1>{state === 'loading' ? 'Загружаем события…' : state === 'empty' ? 'События не найдены' : 'Не удалось загрузить события'}</h1>
    {state === 'loading' ? <div className="matrix-skeleton" aria-hidden="true"><span /><span /><span /></div> : <p>{state === 'empty' ? 'На выбранную дату нет доступных событий. Выберите другую дату в расписании.' : 'Попробуйте загрузить данные ещё раз.'}</p>}
    <button type="button" onClick={state === 'error' ? onRetry : onSchedule}>{state === 'loading' ? 'Вернуться к расписанию' : state === 'empty' ? 'Открыть расписание' : 'Повторить'}</button>
    {state === 'error' && <button type="button" onClick={onSchedule}>Вернуться к расписанию</button>}
  </section>;
}
