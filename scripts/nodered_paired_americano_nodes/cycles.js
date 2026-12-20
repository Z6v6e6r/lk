function pairedCycleState(tournament) {
  return tournament?.tournamentType === 'paired_americano' && tournament.params?.pairedAmericanoCycles?.version === 1
    ? tournament.params.pairedAmericanoCycles : null;
}

function pairedCycleError(code, message, status = 409) {
  return { error: { code, message, status } };
}

function pairedCycleCreate(input) {
  const params = input?.params;
  if (!params || typeof params !== 'object') return null;
  const enabled = input.tournamentType === 'paired_americano' && params.pairedAmericanoMultipleCycles === true;
  delete params.pairedAmericanoCycles;
  delete params.pairedAmericanoMultipleCycles;
  if (!enabled) return null;
  const { courts, rounds, targetScore } = input;
  const pairs = params.pairAssignments;
  const participants = Array.isArray(input.participants) ? input.participants.map(player => player?.id) : [];
  const invalid = () => pairedCycleError('PAIRED_AMERICANO_INVALID_DRAW', 'Проверьте пары, корты и сетку первого круга', 422);
  if (!Array.isArray(pairs) || pairs.length < 2 || !pairs.every(pair => Array.isArray(pair) && pair.length === 2)
      || !Array.isArray(courts) || !courts.length || courts.some(court => typeof court !== 'string' || !court)
      || !Array.isArray(rounds) || !rounds.length || !Number.isInteger(targetScore) || targetScore < 1 || targetScore > 99) return invalid();
  const players = pairs.flat();
  if (!players.every(id => typeof id === 'string' && id.length > 0) || new Set(players).size !== players.length
      || participants.length !== players.length || new Set(participants).size !== players.length
      || !players.every(id => participants.includes(id))) return invalid();
  const pairKey = pair => JSON.stringify([...pair].sort());
  const pairIndices = new Map(pairs.map((pair, index) => [pairKey(pair), index]));
  const encounters = new Set();
  const matchIds = new Set();
  const cleanRounds = [];
  for (const [index, round] of rounds.entries()) {
    if (!round || round.id !== 'round-' + (index + 1) || round.index !== index + 1
        || !Array.isArray(round.matches) || !round.matches.length || round.matches.length > courts.length) return invalid();
    const activePairs = new Set();
    const activeCourts = new Set();
    const matches = [];
    for (const match of round.matches) {
      if (!match || typeof match.id !== 'string' || !match.id || match.id.startsWith('cycle-') || matchIds.has(match.id)
          || match.score1 != null || match.score2 != null
          || !Array.isArray(match.pair1) || !Array.isArray(match.pair2)
          || !courts.includes(match.court) || activeCourts.has(match.court)) return invalid();
      const left = pairIndices.get(pairKey(match.pair1));
      const right = pairIndices.get(pairKey(match.pair2));
      if (left == null || right == null || left === right || activePairs.has(left) || activePairs.has(right)) return invalid();
      const encounter = [left, right].sort((a, b) => a - b).join(':');
      if (encounters.has(encounter)) return invalid();
      encounters.add(encounter);
      activePairs.add(left);
      activePairs.add(right);
      activeCourts.add(match.court);
      matchIds.add(match.id);
      matches.push({ id: match.id, court: match.court, courtIndex: courts.indexOf(match.court), pair1: match.pair1, pair2: match.pair2, score1: null, score2: null });
    }
    const byes = pairs.filter((_, pairIndex) => !activePairs.has(pairIndex)).flat();
    cleanRounds.push({ id: round.id, index: round.index, byes, matches });
  }
  if (encounters.size !== pairs.length * (pairs.length - 1) / 2) return invalid();
  input.rounds = cleanRounds;
  for (const key of ['summary', 'standings', 'totals', 'playerLogs']) delete input[key];
  for (const key of ['status', 'state', 'tournamentStatus', 'finished', 'isFinished', 'tournamentFinished', 'manualFinish', 'finishedAt', 'completedAt', 'manualFinishedAt']) delete params[key];
  params.pairedAmericanoCycles = { version: 1, number: 1, revision: 0, roundsPerCycle: rounds.length, completedCycles: 0, phase: 'playing' };
  return null;
}

function pairedCycleNextDraw(rounds, state) {
  const seed = rounds.slice(0, state.roundsPerCycle);
  const encounter = match => JSON.stringify([match.pair1.slice().sort(), match.pair2.slice().sort()].sort());
  const previous = new Set(rounds[rounds.length - 1].matches.map(encounter));
  const preferred = (state.number - 1) % seed.length;
  let first = preferred;
  let repeats = Infinity;
  for (let offset = 0; offset < seed.length; offset++) {
    const index = (preferred + offset) % seed.length;
    const count = seed[index].matches.filter(match => previous.has(encounter(match))).length;
    if (count < repeats) {
      first = index;
      repeats = count;
    }
  }
  return seed.map((_, offset) => {
    const round = seed[(first + offset) % seed.length];
    const id = 'cycle-' + (state.number + 1) + '-round-' + (offset + 1);
    return { id, index: rounds.length + offset + 1, byes: round.byes,
      matches: round.matches.map(({ court, courtIndex, pair1, pair2 }, matchIndex) => ({
        id: id + '-match-' + (matchIndex + 1), court, courtIndex, pair1, pair2, score1: null, score2: null,
      })),
    };
  });
}

function pairedCyclePlan(tournament, body, nowIso) {
  const state = pairedCycleState(tournament);
  const request = body?.params || {};
  const command = request.pairedAmericanoCycleCommand;
  if (!state) return command != null || request.pairedAmericanoRevision != null
    ? pairedCycleError('PAIRED_AMERICANO_MODE_REQUIRED', 'Турнир с несколькими кругами не найден') : null;
  if ((command?.expectedRevision ?? request.pairedAmericanoRevision) !== state.revision) {
    return pairedCycleError('PAIRED_AMERICANO_REVISION_CHANGED', 'Протокол изменился. Обновите результаты и повторите действие');
  }
  if ((state.phase === 'finished' && command?.action !== 'resume')
      || tournament.archived === true || tournament.cancelled === true || tournament.canceled === true) {
    return pairedCycleError('TOURNAMENT_CLOSED', 'Турнир завершён');
  }
  const allRounds = tournament.rounds;
  const start = (state.number - 1) * state.roundsPerCycle;
  if (!Array.isArray(allRounds) || allRounds.length !== state.number * state.roundsPerCycle) {
    return pairedCycleError('PAIRED_AMERICANO_DRAW_CHANGED', 'Требуется проверка сетки турнира');
  }
  const active = allRounds.slice(start);
  const results = Array.isArray(body.results) ? body.results : [];
  const next = { ...state, revision: state.revision + 1 };
  const params = {};
  let rounds = allRounds;
  let excluded = [];
  if (command != null) {
    if (results.length || !['start_next', 'finish', 'resume'].includes(command.action)) {
      return pairedCycleError('PAIRED_AMERICANO_COMMAND_INVALID', 'Некорректное действие с кругом', 422);
    }
    if (command.action === 'start_next') {
      if (state.phase !== 'between_cycles' || active.some(round => !round.matches.length
          || round.matches.some(match => match.score1 == null || match.score2 == null))) {
        return pairedCycleError('PAIRED_AMERICANO_CYCLE_INCOMPLETE', 'Сохраните все счета текущего круга');
      }
      rounds = [...allRounds, ...pairedCycleNextDraw(allRounds, state)];
      next.number += 1;
      next.phase = 'playing';
    } else if (command.action === 'resume') {
      if (state.phase !== 'finished' || tournament.params.manualFinish !== true) {
        return pairedCycleError('TOURNAMENT_NOT_CLOSED', 'Возобновить можно только турнир, завершённый вручную');
      }
      if (String(tournament.params.syncStatus ?? '').trim().toLowerCase() === 'synced_viva') {
        return pairedCycleError('TOURNAMENT_ALREADY_SYNCED', 'Турнир уже синхронизирован с Viva');
      }
      next.phase = 'playing';
      params.resumeRequested = true;
      if (tournament.params.manualTournament === true) params.localStatus = 'draft';
    } else {
      if (state.phase === 'playing') {
        excluded = active;
        rounds = allRounds.slice(0, start);
      }
      next.phase = 'finished';
      Object.assign(params, { status: 'completed', finished: true, manualFinish: true, finishedAt: nowIso, completedAt: nowIso });
      if (tournament.params.manualTournament === true) {
        params.localStatus = 'conducted_local';
        params.syncStatus = tournament.params.syncStatus === 'synced_viva' ? 'synced_viva' : 'pending_viva';
      }
    }
  } else {
    const matchIds = new Set();
    const valid = results.length && results.every(result => {
      const match = active.find(round => round.id === result?.roundId)?.matches.find(match => match.id === result?.matchId);
      if (!match || matchIds.has(match.id)) return false;
      matchIds.add(match.id);
      return Number.isInteger(result.score1) && Number.isInteger(result.score2) && result.score1 >= 0 && result.score2 >= 0
        && result.score1 + result.score2 === tournament.targetScore;
    });
    if (!valid) return pairedCycleError('PAIRED_AMERICANO_SCORE_INVALID', 'Проверьте счёт и текущий круг', 422);
  }
  return { rounds, excluded, next, params,
    results: results.map(({ roundId, matchId, score1, score2 }) => ({ roundId, matchId, score1, score2 })),
  };
}

function pairedCycleProject(result, plan) {
  const set = result.mongoUpdate.$set;
  const { next, excluded } = plan;
  const summary = set.summary;
  if (next.phase !== 'finished') {
    const complete = summary.completedRounds === summary.totalRounds;
    next.phase = complete ? 'between_cycles' : 'playing';
    next.completedCycles = complete ? next.number : next.number - 1;
    summary.status = 'in_progress';
  }
  set.params.pairedAmericanoCycles = next;
  if (excluded.length) {
    set.rounds = [...set.rounds, ...excluded.map(round => ({
      id: round.id, index: round.index, byes: round.byes,
      matches: round.matches.map(({ id, court, courtIndex, pair1, pair2, score1, score2 }) => ({
        id, court, courtIndex, pair1, pair2, score1, score2,
      })),
    }))];
    if (next.completedCycles === 0) {
      set.standings = [];
      set.totals = {};
      set.playerLogs = {};
    }
  }
  for (const field of ['rounds', 'summary', 'params', 'standings', 'totals', 'playerLogs']) result.payload[field] = set[field];
}
