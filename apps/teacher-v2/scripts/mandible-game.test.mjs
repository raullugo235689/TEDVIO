import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildQuestionBank, parseRoster, createGame, drawTurn, placeAnswer, recordTurn,
  startNextRound, summarizeGame, storageKey, encodeSession, restoreSession,
  csvCell, createResultsCsv,
} from '../src/features/mandible/game-model.ts';
import { MANDIBLE_DATA } from '../src/features/mandible/mandible-data.ts';

const questions = buildQuestionBank(MANDIBLE_DATA);
const names = Array.from({ length: 35 }, (_, index) => `Estudiante de prueba ${String(index + 1).padStart(2, '0')}`);
const owner = 'docente-de-prueba';
const now = '2026-12-09T15:00:00.000Z';
const clone = value => structuredClone(value);

function randomSequence(seed = 7283) {
  let value = seed >>> 0;
  return () => {
    value = (Math.imul(value, 1664525) + 1013904223) >>> 0;
    return value / 0x100000000;
  };
}

function answerCurrent(state, correct = true) {
  const question = questions.find(item => item.key === state.current.questionKey);
  assert.ok(question, 'el señalamiento sorteado debe existir');
  const answer = correct ? question.label : state.current.options.find(label => label !== question.label);
  assert.ok(answer, 'el turno debe incluir una respuesta alternativa');
  return recordTurn(placeAnswer(state, answer), questions, false, now);
}

function completeRound(initial, random = randomSequence()) {
  let state = initial;
  const drawn = [];
  for (let turn = 0; turn < state.roster.length; turn += 1) {
    state = drawTurn(state, questions, random, `ronda-${state.round}-turno-${turn}`);
    assert.ok(state.current);
    drawn.push(clone(state.current));
    state = turn % 3 === 2 ? recordTurn(state, questions, true, now) : answerCurrent(state, turn % 3 === 0);
  }
  return { state, drawn };
}

function csvRows(csv) {
  const rows = [];
  let row = [], field = '', quoted = false;
  const text = csv.replace(/^\uFEFF/, '');
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '"') {
      if (quoted && text[index + 1] === '"') { field += '"'; index += 1; }
      else quoted = !quoted;
    } else if (!quoted && character === ',') { row.push(field); field = ''; }
    else if (!quoted && character === '\r' && text[index + 1] === '\n') {
      row.push(field); rows.push(row); row = []; field = ''; index += 1;
    } else field += character;
  }
  assert.equal(quoted, false, 'el CSV debe cerrar todos sus campos');
  row.push(field); rows.push(row);
  return rows;
}

test('la lámina ampliada conserva tres vistas y 32 señalamientos dentro de su encuadre', () => {
  assert.equal(MANDIBLE_DATA.width, 3840);
  assert.equal(MANDIBLE_DATA.height, 3295);
  assert.equal(MANDIBLE_DATA.views.length, 3);
  assert.equal(questions.length, 32);
  assert.equal(new Set(questions.map(question => question.key)).size, 32);
  assert.equal(new Set(questions.map(question => question.label)).size, 22);
  for (const question of questions) {
    const { crop } = question.view;
    assert.ok(question.x >= crop.x && question.x <= crop.x + crop.width, `${question.key}: x dentro de la vista`);
    assert.ok(question.y >= crop.y && question.y <= crop.y + crop.height, `${question.key}: y dentro de la vista`);
  }
});

test('acepta 35 alumnos y deduplica espacios, mayúsculas y variantes Unicode sin perder nombres', () => {
  const roster = parseRoster(`\r\n ${names.join(' \r\n')}\n${names[0].toUpperCase()}\n   \n`);
  assert.deepEqual(roster, names);
  assert.deepEqual(parseRoster('  José   Pérez \nJOSE\u0301 PE\u0301REZ\nAna\nANA'), ['José Pérez', 'Ana']);
  assert.equal(createGame([...names, names[0]], questions).roster.length, 35);
  assert.throws(() => createGame([' ', '\n'], questions), /alumno/);
});

test('35 turnos sortean a cada alumno una vez y agotan los 32 señalamientos antes de repetir', () => {
  const random = randomSequence();
  const { state, drawn } = completeRound(createGame(names, questions, false, random), random);
  assert.equal(new Set(drawn.map(turn => turn.studentId)).size, 35);
  assert.equal(new Set(drawn.slice(0, 32).map(turn => turn.questionKey)).size, 32);
  assert.equal(new Set(drawn.slice(32).map(turn => turn.questionKey)).size, 3);
  for (const turn of drawn) {
    assert.equal(turn.options.length, 6);
    assert.equal(new Set(turn.options).size, 6);
    assert.ok(turn.options.includes(questions.find(question => question.key === turn.questionKey).label));
  }
  assert.equal(state.questionDeck.length, 29);
  assert.equal(state.remaining.length, 0);
  assert.equal(state.history.length, 35);
  assert.equal(state.history.filter(entry => entry.result === 'correct').length, 12);
  assert.equal(state.history.filter(entry => entry.result === 'incorrect').length, 12);
  assert.equal(state.history.filter(entry => entry.result === 'absent').length, 11);
  assert.equal(summarizeGame(state).length, 35);
  assert.equal(summarizeGame(state).reduce((sum, row) => sum + row.points, 0), 12);
  assert.equal(summarizeGame(state).reduce((sum, row) => sum + row.answered, 0), 24);
  assert.ok(state.history.filter(entry => entry.result === 'absent').every(entry => entry.answer === null && entry.points === null));
});

test('un turno pendiente bloquea otro sorteo, y una respuesta se registra una sola vez', () => {
  const initial = createGame(names, questions, false, randomSequence());
  assert.strictEqual(startNextRound(initial), initial);
  const pending = drawTurn(initial, questions, randomSequence(), 'turno-unico');
  assert.strictEqual(drawTurn(pending, questions), pending);
  assert.strictEqual(recordTurn(pending, questions), pending);
  assert.strictEqual(placeAnswer(pending, 'Una etiqueta inexistente'), pending);
  const answered = answerCurrent(pending);
  assert.equal(answered.history.length, 1);
  assert.equal(answered.current.result, 'correct');
  assert.strictEqual(recordTurn(answered, questions), answered);
  assert.strictEqual(recordTurn(answered, questions, true), answered);
  assert.strictEqual(placeAnswer(answered, answered.current.options[0]), answered);
  assert.equal(pending.history.length, 0, 'las transiciones no modifican la sesión anterior');
  assert.equal(initial.remaining.length, 35);
});

test('una ausencia descarta la etiqueta elegida y no se contabiliza como respuesta incorrecta', () => {
  let state = drawTurn(createGame(['Ana'], questions), questions, randomSequence(), 'ausencia');
  state = placeAnswer(state, state.current.options[0]);
  state = recordTurn(state, questions, true, now);
  assert.equal(state.current.answer, null);
  assert.equal(state.current.result, 'absent');
  assert.equal(state.history[0].points, null);
  assert.deepEqual(summarizeGame(state)[0], { id: 'alumno-1', name: 'Ana', answered: 0, correct: 0, incorrect: 0, absent: 1, points: 0 });
  assert.strictEqual(recordTurn(state, questions, true), state);
});

test('la ronda siguiente conserva el historial y vuelve a ofrecer los 35 alumnos', () => {
  const { state } = completeRound(createGame(names, questions));
  const finished = drawTurn(state, questions);
  assert.equal(finished.roundFinished, true);
  const next = startNextRound(finished, randomSequence(42));
  assert.equal(next.round, 2);
  assert.equal(next.roundFinished, false);
  assert.equal(next.current, null);
  assert.equal(next.remaining.length, 35);
  assert.equal(new Set(next.remaining).size, 35);
  assert.deepEqual(next.history, state.history);
  assert.ok(summarizeGame(next, 2).every(row => row.answered === 0 && row.absent === 0 && row.points === 0));
  const second = completeRound(next, randomSequence(78));
  assert.equal(second.state.history.length, 70);
  assert.equal(new Set(second.drawn.map(turn => turn.studentId)).size, 35);
  assert.equal(summarizeGame(second.state, 1).reduce((sum, row) => sum + row.points, 0), 12);
  assert.equal(summarizeGame(second.state, 2).reduce((sum, row) => sum + row.points, 0), 12);
  assert.equal(summarizeGame(second.state).reduce((sum, row) => sum + row.points, 0), 24);
});

test('restaura exactamente una respuesta pendiente y aísla las sesiones por docente', () => {
  let state = drawTurn(createGame(names, questions), questions, randomSequence(), 'pendiente-guardado');
  state = placeAnswer(state, state.current.options[2]);
  const raw = encodeSession(owner, state);
  assert.deepEqual(restoreSession(raw, owner, questions), state);
  assert.equal(restoreSession(raw, 'otro-docente', questions), null);
  assert.equal(restoreSession(raw, '', questions), null);
  assert.notEqual(storageKey(owner), storageKey('otro-docente'));
  assert.equal(recordTurn(restoreSession(raw, owner, questions), questions, false, now).history.length, 1);
});

test('restaura el cierre completo y una segunda ronda pendiente con su historial intacto', () => {
  const { state } = completeRound(createGame(names, questions));
  const finished = drawTurn(state, questions);
  assert.deepEqual(restoreSession(encodeSession(owner, finished), owner, questions), finished);
  const next = drawTurn(startNextRound(finished), questions, randomSequence(), 'segunda-ronda');
  assert.deepEqual(restoreSession(encodeSession(owner, next), owner, questions), next);
});

test('rechaza sesiones corruptas que duplican alumnos, alteran rondas o contradicen la puntuación', () => {
  const pending = drawTurn(createGame(names, questions), questions, randomSequence(), 'pendiente-validacion');
  const answered = answerCurrent(pending);
  const corruptions = [
    [pending, game => { game.version = 2; }],
    [pending, game => { game.round = 0; }],
    [pending, game => { game.round = 1.5; }],
    [pending, game => { game.round = 2; }],
    [pending, game => { game.roster[1].id = game.roster[0].id; }],
    [pending, game => { game.remaining.push(game.remaining[0]); }],
    [pending, game => { game.remaining[0] = 'alumno-inexistente'; }],
    [pending, game => { game.remaining[0] = game.current.studentId; }],
    [pending, game => { game.questionDeck[0] = 'pregunta-inexistente'; }],
    [pending, game => { game.questionDeck[1] = game.questionDeck[0]; }],
    [pending, game => { game.current.options[1] = game.current.options[0]; }],
    [pending, game => { game.current.answer = 'Etiqueta inexistente'; }],
    [pending, game => { game.roundFinished = true; }],
    [pending, game => { game.current = null; }],
    [answered, game => { game.history.push(clone(game.history[0])); }],
    [answered, game => { game.history.push({ ...game.history[0], id: 'otra-identidad' }); }],
    [answered, game => { game.history[0].points = 9; }],
    [answered, game => { game.history[0].round = 2; }],
    [answered, game => { game.history[0].createdAt = 'fecha-no-valida'; }],
    [answered, game => { game.history[0].result = 'incorrect'; game.history[0].points = 0; }],
    [answered, game => { game.current.studentId = game.remaining[0]; }],
  ];
  for (const [initial, corrupt] of corruptions) {
    const value = clone(initial);
    corrupt(value);
    assert.equal(restoreSession(encodeSession(owner, value), owner, questions), null, corrupt.toString());
  }
  for (const raw of [null, '', '{', 'null', '{}', '[]']) assert.equal(restoreSession(raw, owner, questions), null);
});

test('CSV conserva las 35 filas y protege nombres que podrían interpretarse como fórmulas', () => {
  for (const value of ['=SUM(1,2)', '+1', '-1', '@SUM(A1)', '  =HYPERLINK("x")', '\t@SUM(A1)']) {
    assert.equal(csvRows(csvCell(value))[0][0], `'${value}`);
  }
  assert.equal(csvRows(csvCell('García, Ana "Luz"'))[0][0], 'García, Ana "Luz"');
  const exportNames = ['=HYPERLINK("x")', 'García, Ana "Luz"', ...names.slice(2)];
  const { state } = completeRound(createGame(exportNames, questions, false, randomSequence()));
  const csv = createResultsCsv(state, questions);
  assert.ok(csv.startsWith('\uFEFF'));
  const rows = csvRows(csv);
  assert.equal(rows.length, 36);
  assert.ok(rows.every(row => row.length === rows[0].length));
  assert.equal(rows[0][7], 'Fecha y hora (Los Mochis)');
  assert.ok(rows.slice(1).some(row => row[0] === '\'=HYPERLINK("x")'));
  assert.ok(rows.slice(1).some(row => row[0] === 'García, Ana "Luz"'));
  assert.equal(rows.slice(1).filter(row => row[5] === 'Correcta').length, 12);
  assert.equal(rows.slice(1).filter(row => row[5] === 'Incorrecta').length, 12);
  assert.equal(rows.slice(1).filter(row => row[5] === 'Ausente' && row[6] === '').length, 11);
  assert.ok(rows.slice(1).every(row => /08:00:00/.test(row[7])));
});
