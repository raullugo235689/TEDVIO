export interface MandibleStructure { id: string; label: string; x: number; y: number }
export interface MandibleView {
  id: string;
  title: string;
  crop: { x: number; y: number; width: number; height: number };
  structures: MandibleStructure[];
}
export interface MandibleData { image: string; width: number; height: number; views: MandibleView[] }
export interface Question extends MandibleStructure { key: string; view: MandibleView }
export interface Student { id: string; name: string }
export type TurnResult = 'correct' | 'incorrect' | 'absent';
export interface CurrentTurn {
  id: string;
  studentId: string;
  questionKey: string;
  options: string[];
  answer: string | null;
  result: TurnResult | null;
}
export interface HistoryEntry {
  id: string;
  studentId: string;
  round: number;
  questionKey: string;
  answer: string | null;
  result: TurnResult;
  points: number | null;
  createdAt: string;
}
export interface GameState {
  version: 1;
  roster: Student[];
  demo: boolean;
  round: number;
  roundFinished: boolean;
  remaining: string[];
  questionDeck: string[];
  current: CurrentTurn | null;
  history: HistoryEntry[];
}
export interface SummaryRow extends Student { answered: number; correct: number; incorrect: number; absent: number; points: number }

export function buildQuestionBank(data: MandibleData): Question[] {
  return data.views.flatMap(view => view.structures.map(structure => ({ ...structure, view, key: `${view.id}:${structure.id}` })));
}

export function shuffle<T>(items: readonly T[], random: () => number = Math.random): T[] {
  const result = [...items];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const chosen = Math.floor(random() * (index + 1));
    [result[index], result[chosen]] = [result[chosen]!, result[index]!];
  }
  return result;
}

export function parseRoster(text: string): string[] {
  const seen = new Set<string>();
  return text.split(/\r?\n/).map(name => name.trim().replace(/\s+/g, ' ').normalize('NFC')).filter(name => {
    const key = name.toLocaleLowerCase('es');
    if (!name || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export function createGame(names: string[], questions: Question[], demo = false, random: () => number = Math.random): GameState {
  const cleaned = parseRoster(names.join('\n'));
  if (!cleaned.length || !questions.length) throw new Error('Agrega al menos un alumno para comenzar.');
  const roster = cleaned.map((name, index) => ({ id: `alumno-${index + 1}`, name }));
  return {
    version: 1, roster, demo, round: 1, roundFinished: false,
    remaining: shuffle(roster.map(student => student.id), random),
    questionDeck: shuffle(questions.map(question => question.key), random), current: null, history: [],
  };
}

export function drawTurn(state: GameState, questions: Question[], random: () => number = Math.random, id?: string): GameState {
  if (state.roundFinished || (state.current && !state.current.result)) return state;
  if (!state.remaining.length) return { ...state, roundFinished: true };
  const deck = state.questionDeck.length ? [...state.questionDeck] : shuffle(questions.map(question => question.key), random);
  const questionKey = deck.shift();
  const question = questions.find(item => item.key === questionKey);
  if (!question) return state;
  const labels = [...new Set(questions.map(item => item.label))];
  const options = shuffle([question.label, ...shuffle(labels.filter(label => label !== question.label), random).slice(0, 5)], random);
  return {
    ...state, remaining: state.remaining.slice(1), questionDeck: deck,
    current: {
      id: id || `${Date.now()}-${state.round}-${state.history.length}`,
      studentId: state.remaining[0]!, questionKey: question.key, options, answer: null, result: null,
    },
  };
}

export function placeAnswer(state: GameState, label: string): GameState {
  if (!state.current || state.current.result || !state.current.options.includes(label)) return state;
  return { ...state, current: { ...state.current, answer: label } };
}

export function recordTurn(state: GameState, questions: Question[], absent = false, createdAt = new Date().toISOString()): GameState {
  const current = state.current;
  if (!current || current.result || (!absent && !current.answer) || state.history.some(entry => entry.id === current.id)) return state;
  const question = questions.find(item => item.key === current.questionKey);
  if (!question) return state;
  const result: TurnResult = absent ? 'absent' : current.answer === question.label ? 'correct' : 'incorrect';
  const answer = absent ? null : current.answer;
  const entry: HistoryEntry = {
    id: current.id, studentId: current.studentId, round: state.round, questionKey: current.questionKey,
    answer, result, points: result === 'absent' ? null : result === 'correct' ? 1 : 0, createdAt,
  };
  return { ...state, current: { ...current, answer, result }, history: [...state.history, entry] };
}

export function startNextRound(state: GameState, random: () => number = Math.random): GameState {
  if (!state.roundFinished) return state;
  return { ...state, round: state.round + 1, roundFinished: false, remaining: shuffle(state.roster.map(student => student.id), random), current: null };
}

export function summarizeGame(state: GameState, round?: number): SummaryRow[] {
  return state.roster.map(student => {
    const entries = state.history.filter(entry => entry.studentId === student.id && (round === undefined || entry.round === round));
    const correct = entries.filter(entry => entry.result === 'correct').length;
    const incorrect = entries.filter(entry => entry.result === 'incorrect').length;
    return { ...student, answered: correct + incorrect, correct, incorrect, absent: entries.filter(entry => entry.result === 'absent').length, points: correct };
  });
}

export const storageKey = (ownerId: string): string => `tedvio:mandible:v1:${ownerId}`;

export function encodeSession(ownerId: string, game: GameState): string {
  return JSON.stringify({ version: 1, ownerId, game });
}

export function restoreSession(raw: string | null, ownerId: string, questions: Question[]): GameState | null {
  if (!raw || !ownerId) return null;
  try {
    const envelope = JSON.parse(raw);
    if (!envelope || envelope.version !== 1 || envelope.ownerId !== ownerId) return null;
    const game = envelope.game as GameState;
    if (!game || game.version !== 1 || !Array.isArray(game.roster) || !game.roster.length ||
      !Array.isArray(game.remaining) || !Array.isArray(game.history) || !Array.isArray(game.questionDeck) ||
      !Number.isInteger(game.round) || game.round < 1 || typeof game.roundFinished !== 'boolean' || typeof game.demo !== 'boolean') return null;
    const ids = new Set<string>();
    for (const student of game.roster) {
      if (!student || typeof student.id !== 'string' || !student.id || typeof student.name !== 'string' || !student.name.trim() || ids.has(student.id)) return null;
      ids.add(student.id);
    }
    const bank = new Map(questions.map(question => [question.key, question]));
    const labels = new Set(questions.map(question => question.label));
    if (game.remaining.some(id => !ids.has(id)) || new Set(game.remaining).size !== game.remaining.length ||
      game.questionDeck.some(key => !bank.has(key)) || new Set(game.questionDeck).size !== game.questionDeck.length) return null;
    const historyIds = new Set<string>();
    const participation = new Set<string>();
    for (const entry of game.history) {
      const question = bank.get(entry.questionKey);
      if (!entry || !question || !ids.has(entry.studentId) || typeof entry.id !== 'string' || !entry.id || historyIds.has(entry.id) ||
        !Number.isInteger(entry.round) || entry.round < 1 || entry.round > game.round ||
        !['correct', 'incorrect', 'absent'].includes(entry.result) || typeof entry.createdAt !== 'string' || !Number.isFinite(Date.parse(entry.createdAt))) return null;
      const participationKey = `${entry.round}:${entry.studentId}`;
      if (participation.has(participationKey)) return null;
      participation.add(participationKey);
      historyIds.add(entry.id);
      if (entry.result === 'absent' ? entry.answer !== null || entry.points !== null :
        typeof entry.answer !== 'string' || !labels.has(entry.answer) || entry.points !== (entry.result === 'correct' ? 1 : 0) ||
        (entry.answer === question.label) !== (entry.result === 'correct')) return null;
    }
    const completed = game.history.filter(entry => entry.round === game.round);
    if (game.remaining.some(id => participation.has(`${game.round}:${id}`))) return null;
    const current = game.current;
    if (current !== null) {
      if (!current || !ids.has(current.studentId) || game.remaining.includes(current.studentId) || !bank.has(current.questionKey) ||
        typeof current.id !== 'string' || !current.id || !Array.isArray(current.options) ||
        current.options.some(label => !labels.has(label)) || new Set(current.options).size !== current.options.length ||
        !current.options.includes(bank.get(current.questionKey)!.label) ||
        (current.answer !== null && !current.options.includes(current.answer)) ||
        (current.result !== null && !['correct', 'incorrect', 'absent'].includes(current.result))) return null;
      const entry = game.history.find(item => item.id === current.id);
      if (current.result) {
        if (!entry || entry.round !== game.round || entry.studentId !== current.studentId || entry.questionKey !== current.questionKey || entry.result !== current.result || entry.answer !== current.answer) return null;
      } else if (entry || participation.has(`${game.round}:${current.studentId}`)) return null;
    }
    if (completed.length + game.remaining.length + (current && !current.result ? 1 : 0) !== game.roster.length) return null;
    for (let round = 1; round < game.round; round += 1) {
      if (game.history.filter(entry => entry.round === round).length !== game.roster.length) return null;
    }
    if (game.roundFinished && (game.remaining.length || completed.length !== game.roster.length || (current && !current.result))) return null;
    return game;
  } catch { return null; }
}

export function csvCell(value: unknown): string {
  let text = String(value ?? '');
  if (/^[\s]*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export function createResultsCsv(state: GameState, questions: Question[]): string {
  const date = new Intl.DateTimeFormat('es-MX', { timeZone: 'America/Mazatlan', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
  const results: Record<TurnResult, string> = { correct: 'Correcta', incorrect: 'Incorrecta', absent: 'Ausente' };
  const rows: unknown[][] = [['Alumno', 'Ronda', 'Vista', 'Estructura correcta', 'Respuesta elegida', 'Resultado', 'Puntos', 'Fecha y hora (Los Mochis)', 'Sesión']];
  for (const entry of state.history) {
    const question = questions.find(item => item.key === entry.questionKey);
    rows.push([state.roster.find(student => student.id === entry.studentId)?.name, entry.round, question?.view.title, question?.label, entry.answer, results[entry.result], entry.points, date.format(new Date(entry.createdAt)), state.demo ? 'Ejemplo' : 'Clase']);
  }
  return '\uFEFF' + rows.map(row => row.map(csvCell).join(',')).join('\r\n');
}
