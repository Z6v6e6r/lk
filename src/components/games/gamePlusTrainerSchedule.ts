import { isGamePlusTrainerSummary, mergeGroupTrainingLists, type GroupTrainingSummary } from "../../utils/groupScheduleModel.ts";

// Each date fans out to the base schedule and three station reads. Fetch just
// one day at a time and let the visitor request the next part of the calendar.
export const TRAINER_DAYS_PER_PAGE = 5;

type TrainingDay = { data: GroupTrainingSummary[] | null; partial?: boolean };

export async function loadUpcomingTrainings(
  dates: readonly string[],
  completed: Map<string, GroupTrainingSummary[]>,
  read: (day: string) => Promise<TrainingDay>,
  signal: AbortSignal,
  show: (trainings: GroupTrainingSummary[]) => void,
) {
  let partial = false;
  let trainings: GroupTrainingSummary[] = [];
  for (const day of dates) {
    if (signal.aborted) return;
    const cached = completed.get(day);
    const result: TrainingDay = cached ? { data: cached } : await read(day).catch(() => ({ data: null }));
    if (signal.aborted) return;
    if (result.partial || !result.data) partial = true;
    if (!result.data) continue;
    const dayTrainings = cached ?? result.data.filter(isGamePlusTrainerSummary);
    if (!result.partial) completed.set(day, dayTrainings);
    trainings = mergeGroupTrainingLists(trainings, dayTrainings);
    if (!cached) show(trainings);
  }
  return { data: trainings, partial };
}
