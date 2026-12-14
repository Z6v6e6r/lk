export type ScheduleState = 'loading' | 'empty' | 'error';

// A missing event can arrive as a successful empty result, or as a
// not-found status. Network and access errors must offer a read retry.
export function scheduleReadState(result: {
  status: number | null;
  error: unknown;
  data: unknown;
}): Exclude<ScheduleState, 'loading'> | null {
  if (result.status === 404 || result.status === 410) return 'empty';
  if (result.error || result.status === null || result.status < 200 || result.status >= 300) return 'error';
  return result.data == null ? 'empty' : null;
}
