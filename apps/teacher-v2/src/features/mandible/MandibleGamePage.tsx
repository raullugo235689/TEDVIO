import { useCallback, useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useAuth } from '../auth/AuthProvider';
import { MANDIBLE_DATA } from './mandible-data';
import { buildQuestionBank, createGame, createResultsCsv, drawTurn, encodeSession, parseRoster, placeAnswer, recordTurn, restoreSession, shuffle, startNextRound, storageKey, summarizeGame, type GameState, type MandibleView, type Question } from './game-model';
import './mandible.css';

const questions = buildQuestionBank(MANDIBLE_DATA);
const questionByKey = new Map(questions.map(question => [question.key, question]));
const exampleNames = ['Alumno 1', 'Alumno 2', 'Alumno 3', 'Alumno 4', 'Alumno 5'];

function readGame(ownerId: string): GameState | null {
  try { return restoreSession(localStorage.getItem(storageKey(ownerId)), ownerId, questions); } catch { return null; }
}

function canSave(ownerId: string): boolean {
  try {
    const key = `${storageKey(ownerId)}:available`;
    localStorage.setItem(key, '1');
    localStorage.removeItem(key);
    return true;
  } catch { return false; }
}

function GameDialog({ open, title, className = '', onClose, children }: { open: boolean; title: string; className?: string; onClose(): void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open && !ref.current?.open) ref.current?.showModal();
    if (!open && ref.current?.open) ref.current.close();
  }, [open]);
  return <dialog ref={ref} className={className} aria-label={title} onCancel={event => { event.preventDefault(); onClose(); }} onClose={onClose}>{children}</dialog>;
}

function ResultsTable({ game, round }: { game: GameState; round?: number }) {
  return <div className="table-wrap"><table><thead><tr>{['Alumno', 'Respuestas', 'Aciertos', 'Errores', 'Ausencias', 'Puntos'].map((label, index) => <th key={label} scope="col" className={index ? 'numeric' : undefined}>{label}</th>)}</tr></thead><tbody>{summarizeGame(game, round).map(row => <tr key={row.id}><td>{row.name}</td><td className="numeric">{row.answered}</td><td className="numeric">{row.correct}</td><td className="numeric">{row.incorrect}</td><td className="numeric">{row.absent}</td><td className="numeric">{row.points}</td></tr>)}</tbody></table></div>;
}

function cropStyles(view: MandibleView): { stage: CSSProperties; image: CSSProperties } {
  const crop = view.crop;
  return {
    stage: { '--stage-aspect': `${crop.width} / ${crop.height}`, '--stage-ratio': String(crop.width / crop.height) } as CSSProperties,
    image: { width: `${MANDIBLE_DATA.width / crop.width * 100}%`, height: `${MANDIBLE_DATA.height / crop.height * 100}%`, left: `${-crop.x / crop.width * 100}%`, top: `${-crop.y / crop.height * 100}%` },
  };
}

function targetStyle(question: Question): CSSProperties {
  return { left: `${(question.x - question.view.crop.x) / question.view.crop.width * 100}%`, top: `${(question.y - question.view.crop.y) / question.view.crop.height * 100}%` };
}

type ActiveDrag = { pointerId: number; label: string; startX: number; startY: number; x: number; y: number; moved: boolean; turnId: string; element: HTMLButtonElement };
type Ghost = { label: string; x: number; y: number };

export function MandibleGame({ ownerId }: { ownerId: string }) {
  const [game, setGame] = useState<GameState | null>(() => readGame(ownerId));
  const stateRef = useRef(game);
  const [storageAvailable, setStorageAvailable] = useState(() => canSave(ownerId));
  const [rosterText, setRosterText] = useState('');
  const [rosterError, setRosterError] = useState('');
  const [editing, setEditing] = useState(false);
  const [selectedLabel, setSelectedLabel] = useState<string | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [candidate, setCandidate] = useState('');
  const [imageReady, setImageReady] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [modal, setModal] = useState<'results' | 'image' | 'replace' | null>(null);
  const [replacement, setReplacement] = useState<{ names: string[]; demo: boolean } | null>(null);
  const [ghost, setGhost] = useState<Ghost | null>(null);
  const [overTarget, setOverTarget] = useState(false);
  const [fullscreen, setFullscreen] = useState(false);
  const drawingRef = useRef(false);
  const drawTimer = useRef<number | undefined>(undefined);
  const drag = useRef<ActiveDrag | null>(null);
  const scrollFrame = useRef<number | undefined>(undefined);
  const ignoreClickUntil = useRef(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const targetRef = useRef<HTMLButtonElement>(null);
  const firstOptionRef = useRef<HTMLButtonElement>(null);
  const drawButtonRef = useRef<HTMLButtonElement>(null);
  const nextRoundRef = useRef<HTMLButtonElement>(null);
  const rosterRef = useRef<HTMLTextAreaElement>(null);
  const downloadUrls = useRef(new Map<string, number>());

  const commit = useCallback((next: GameState) => {
    stateRef.current = next;
    setGame(next);
    try { localStorage.setItem(storageKey(ownerId), encodeSession(ownerId, next)); setStorageAvailable(true); }
    catch { setStorageAvailable(false); }
  }, [ownerId]);

  const cancelDrag = useCallback(() => {
    const active = drag.current;
    drag.current = null;
    if (scrollFrame.current !== undefined) window.cancelAnimationFrame(scrollFrame.current);
    scrollFrame.current = undefined;
    if (active) {
      try { if (active.element.hasPointerCapture(active.pointerId)) active.element.releasePointerCapture(active.pointerId); } catch { /* Capture may already have ended. */ }
    }
    setGhost(null);
    setOverTarget(false);
  }, []);

  const stopDrawing = useCallback(() => {
    if (drawTimer.current !== undefined) window.clearTimeout(drawTimer.current);
    drawTimer.current = undefined;
    drawingRef.current = false;
    setDrawing(false);
    setCandidate('');
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') cancelDrag(); };
    const onFullscreen = () => setFullscreen(document.fullscreenElement === rootRef.current);
    window.addEventListener('blur', cancelDrag);
    document.addEventListener('keydown', onKey);
    document.addEventListener('fullscreenchange', onFullscreen);
    return () => {
      window.removeEventListener('blur', cancelDrag);
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('fullscreenchange', onFullscreen);
      if (drawTimer.current !== undefined) window.clearTimeout(drawTimer.current);
      if (scrollFrame.current !== undefined) window.cancelAnimationFrame(scrollFrame.current);
      for (const [url, timer] of downloadUrls.current) { window.clearTimeout(timer); URL.revokeObjectURL(url); }
      downloadUrls.current.clear();
      drag.current = null;
    };
  }, [cancelDrag]);

  const setup = !game || editing;
  const current = game?.current;
  const question = current ? questionByKey.get(current.questionKey) : undefined;
  const view = question?.view || MANDIBLE_DATA.views[0]!;
  const crop = cropStyles(view);
  const completed = game?.history.filter(entry => entry.round === game.round).length || 0;
  const studentName = game?.roster.find(student => student.id === current?.studentId)?.name || 'Listos para comenzar';
  const rosterCount = parseRoster(rosterText).length;
  const storageMessage = storageAvailable
    ? 'La lista y los resultados se guardan en este navegador para tu cuenta de TEDVIO.'
    : 'Este navegador impide guardar el progreso. Descarga los resultados antes de cerrar.';

  useEffect(() => {
    if (modal || drawing || setup) return;
    if (game?.roundFinished) nextRoundRef.current?.focus({ preventScroll: true });
    else if (current && !current.result) firstOptionRef.current?.focus({ preventScroll: true });
    else drawButtonRef.current?.focus({ preventScroll: true });
  }, [current?.id, current?.result, drawing, game?.roundFinished, modal, setup]);

  function startSession(names: string[], demo: boolean, confirmed = false) {
    if (!names.length) { setRosterError('Agrega al menos un nombre para comenzar.'); rosterRef.current?.focus(); return; }
    if (stateRef.current?.history.length && !confirmed) { setReplacement({ names, demo }); setModal('replace'); return; }
    cancelDrag(); stopDrawing();
    setSelectedLabel(null); setEditing(false); setRosterError(''); setModal(null); setReplacement(null);
    commit(createGame(names, questions, demo));
  }

  function drawStudent() {
    const state = stateRef.current;
    if (!state || drawingRef.current || (state.current && !state.current.result)) return;
    cancelDrag(); setSelectedLabel(null);
    const next = drawTurn(state, questions);
    if (next === state) return;
    commit(next);
    if (next.roundFinished) { setAnnouncement(`Ronda ${next.round} terminada. Consulta los resultados.`); return; }
    const turn = next.current!;
    const chosen = next.roster.find(student => student.id === turn.studentId)!;
    const candidates = shuffle(state.remaining.map(id => state.roster.find(student => student.id === id)!.name));
    drawingRef.current = true; setDrawing(true);
    let step = 0;
    const finish = () => {
      if (stateRef.current?.current?.id !== turn.id) return;
      drawTimer.current = undefined; drawingRef.current = false; setDrawing(false); setCandidate('');
      setAnnouncement(`Turno de ${chosen.name}. ${questionByKey.get(turn.questionKey)!.view.title}. Elige y coloca una etiqueta.`);
    };
    const cycle = () => {
      if (step >= 11) { finish(); return; }
      setCandidate(candidates[step % candidates.length]!); step += 1;
      drawTimer.current = window.setTimeout(cycle, step < 7 ? 65 : 115);
    };
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) drawTimer.current = window.setTimeout(finish, 0);
    else cycle();
  }

  function chooseLabel(label: string) {
    const turn = stateRef.current?.current;
    if (!turn || turn.result || drawingRef.current || !turn.options.includes(label)) return;
    setSelectedLabel(label); setAnnouncement(`${label}. Toca el círculo para colocarla.`);
  }

  function placeLabel(label: string) {
    const state = stateRef.current;
    if (!state || drawingRef.current || !imageReady) return;
    const next = placeAnswer(state, label);
    if (next === state) return;
    commit(next); setSelectedLabel(label); setAnnouncement(`${label} colocada. Confirma tu respuesta cuando estés listo.`);
  }

  function grade(absent = false) {
    const state = stateRef.current;
    if (!state || drawingRef.current || (!absent && !imageReady)) return;
    const next = recordTurn(state, questions, absent);
    if (next === state) return;
    cancelDrag(); commit(next);
    setAnnouncement(next.current?.result === 'correct' ? 'Respuesta correcta. Un punto.' : absent ? 'Ausencia registrada.' : `Respuesta incorrecta. Corresponde a ${questionByKey.get(next.current!.questionKey)!.label}.`);
  }

  function editList() {
    const state = stateRef.current;
    if (!state || drawingRef.current) return;
    cancelDrag(); setRosterText(state.roster.map(student => student.name).join('\n')); setEditing(true);
  }

  function downloadResults() {
    const state = stateRef.current;
    if (!state?.history.length) return;
    const url = URL.createObjectURL(new Blob([createResultsCsv(state, questions)], { type: 'text/csv;charset=utf-8' }));
    const date = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mazatlan', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    const anchor = document.createElement('a'); anchor.href = url; anchor.download = `mandibula-resultados-${date}.csv`;
    document.body.append(anchor); anchor.click(); anchor.remove();
    const timer = window.setTimeout(() => { URL.revokeObjectURL(url); downloadUrls.current.delete(url); }, 1000);
    downloadUrls.current.set(url, timer);
  }

  function withinTarget(x: number, y: number): boolean {
    const bounds = targetRef.current?.getBoundingClientRect();
    return !!bounds && x >= bounds.left - 16 && x <= bounds.right + 16 && y >= bounds.top - 16 && y <= bounds.bottom + 16;
  }

  function scrollWhileDragging() {
    const active = drag.current;
    if (!active?.moved) return;
    const edge = 72;
    let distance = active.y < edge ? -Math.ceil((edge - active.y) / 5) : active.y > window.innerHeight - edge ? Math.ceil((active.y - window.innerHeight + edge) / 5) : 0;
    if (distance) {
      let parent = rootRef.current?.parentElement;
      while (parent && parent !== document.body && !(parent.scrollHeight > parent.clientHeight && /auto|scroll/.test(getComputedStyle(parent).overflowY))) parent = parent.parentElement;
      if (parent && parent !== document.body) parent.scrollBy(0, distance); else window.scrollBy(0, distance);
    }
    setOverTarget(withinTarget(active.x, active.y));
    scrollFrame.current = window.requestAnimationFrame(scrollWhileDragging);
  }

  function pointerDown(event: ReactPointerEvent<HTMLButtonElement>, label: string) {
    const turn = stateRef.current?.current;
    if (!turn || turn.result || drawingRef.current || event.button !== 0 || !event.isPrimary) return;
    cancelDrag();
    drag.current = { pointerId: event.pointerId, label, startX: event.clientX, startY: event.clientY, x: event.clientX, y: event.clientY, moved: false, turnId: turn.id, element: event.currentTarget };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function pointerMove(event: ReactPointerEvent<HTMLButtonElement>) {
    const active = drag.current;
    if (!active || event.pointerId !== active.pointerId || stateRef.current?.current?.id !== active.turnId) return;
    active.x = event.clientX; active.y = event.clientY;
    if (!active.moved && Math.hypot(active.x - active.startX, active.y - active.startY) > 7) {
      active.moved = true; chooseLabel(active.label); scrollFrame.current = window.requestAnimationFrame(scrollWhileDragging);
    }
    if (!active.moved) return;
    event.preventDefault(); setGhost({ label: active.label, x: active.x, y: active.y }); setOverTarget(withinTarget(active.x, active.y));
  }

  function pointerUp(event: ReactPointerEvent<HTMLButtonElement>) {
    const active = drag.current;
    if (!active || event.pointerId !== active.pointerId) return;
    const dropped = active.moved && withinTarget(event.clientX, event.clientY) && active.turnId === stateRef.current?.current?.id;
    if (active.moved) ignoreClickUntil.current = Date.now() + 300;
    cancelDrag(); if (dropped) placeLabel(active.label);
  }

  async function toggleFullscreen() {
    try { if (document.fullscreenElement) await document.exitFullscreen(); else await rootRef.current?.requestFullscreen(); }
    catch { setAnnouncement('Esta vista no permite pantalla completa. Puedes ampliar la imagen.'); }
  }

  const result = current?.result;
  const targetLabel = !current ? '' : result === 'absent' ? 'Alumno ausente. Turno registrado.' : result
    ? `Respuesta ${result === 'correct' ? 'correcta' : 'incorrecta'}. Señalamiento: ${question?.label}.`
    : current.answer ? `Etiqueta colocada: ${current.answer}. Puedes cambiarla antes de confirmar.` : 'Colocar la etiqueta elegida en el señalamiento resaltado';
  const roundEntries = game?.history.filter(entry => entry.round === game.round) || [];
  const roundCorrect = roundEntries.filter(entry => entry.result === 'correct').length;
  const roundAbsent = roundEntries.filter(entry => entry.result === 'absent').length;

  return <div ref={rootRef} className="mandible-game" data-testid="mandible-game">
    <header className="app-header"><div className="brand"><h1>Mandíbula</h1><span>Identificación anatómica</span></div><nav aria-label="Controles del juego">
      {game && <><button type="button" className="button quiet" disabled={drawing} onClick={editList}>Lista</button><button type="button" className="button quiet" disabled={drawing} onClick={() => { cancelDrag(); setModal('results'); }}>Resultados</button></>}
      {typeof document !== 'undefined' && document.fullscreenEnabled && <button type="button" className="button quiet fullscreen-button" onClick={() => void toggleFullscreen()}>{fullscreen ? 'Salir de pantalla completa' : 'Pantalla completa'}</button>}
    </nav></header>
    <div className="game-main">
      {setup ? <section className="setup-layout" aria-labelledby="mandible-setup-title">
        <div className="setup-panel"><p className="eyebrow">Práctica en clase</p><h2 id="mandible-setup-title">Prepara <br />tu grupo.</h2><p className="intro">Sortea un alumno y coloca la etiqueta que corresponde al señalamiento.</p>
          <form onSubmit={event => { event.preventDefault(); startSession(parseRoster(rosterText), false); }}><label htmlFor="mandible-roster">Lista de alumnos</label><textarea ref={rosterRef} id="mandible-roster" rows={7} spellCheck={false} placeholder="Pega aquí los nombres de tu grupo, uno por renglón" aria-describedby="mandible-roster-help mandible-roster-error" value={rosterText} onChange={event => { setRosterText(event.target.value); setRosterError(''); }} />
            <div className="form-meta"><p id="mandible-roster-help">Un turno por alumno en cada ronda.</p><span>{rosterCount} {rosterCount === 1 ? 'alumno' : 'alumnos'}</span></div><p id="mandible-roster-error" className="error-text" role="alert">{rosterError}</p><button type="button" className="button primary wide" onClick={() => startSession(parseRoster(rosterText), false)}>Comenzar juego</button></form>
          <button type="button" className="button secondary wide" onClick={() => startSession(exampleNames, true)}>Probar con 5 alumnos de ejemplo</button>{editing && <button type="button" className="button quiet wide" onClick={() => setEditing(false)}>Volver al juego</button>}<p className={`privacy-note${storageAvailable ? '' : ' warning'}`} role="status">{storageMessage}</p>
        </div><figure className="setup-figure"><img src={MANDIBLE_DATA.image} width={MANDIBLE_DATA.width} height={MANDIBLE_DATA.height} alt="Tres vistas de la mandíbula con líneas de señalamiento y sin nombres anatómicos" onLoad={() => { setImageReady(true); setImageFailed(false); }} onError={() => { setImageReady(false); setImageFailed(true); }} />{!imageReady && !imageFailed && <p className="image-loading setup-image-loading" role="status">Cargando lámina…</p>}<figcaption><span>Anterior · Interna · Oblicua</span><span><strong>{questions.length}</strong> señalamientos</span></figcaption>{imageFailed && <p className="error-text" role="alert">La imagen no se pudo cargar. Vuelve a abrir esta actividad.</p>}</figure>
      </section> : game?.roundFinished ? <section className="round-screen" aria-labelledby="mandible-round-title"><p className="eyebrow">Participación completada</p><h2 id="mandible-round-title">Ronda {game.round} terminada</h2><p className="intro">{roundCorrect} aciertos en {roundEntries.length - roundAbsent} respuestas{roundAbsent ? ` · ${roundAbsent} ausencias` : ''}.{game.demo ? ' Sesión de ejemplo.' : ''}</p><ResultsTable game={game} round={game.round} /><div className="round-actions"><button ref={nextRoundRef} type="button" className="button primary" onClick={() => { const state = stateRef.current; if (state) { cancelDrag(); setSelectedLabel(null); commit(startNextRound(state)); } }}>Comenzar otra ronda</button><button type="button" className="button secondary" onClick={downloadResults}>Descargar resultados</button><button type="button" className="button quiet" onClick={editList}>Cambiar lista</button></div><p className="privacy-note">Cada acierto suma 1 punto. Las ausencias se registran por separado.</p></section> : game && <section aria-label="Juego de identificación">
        <div className="session-bar"><div className="session-heading"><p>Ronda {game.round}</p>{game.demo && <span className="demo-note">Sesión de ejemplo</span>}</div><div className="round-progress"><div className="progress-details"><p className="progress-status">{completed} / {game.roster.length} turnos</p><p>{game.remaining.length} {game.remaining.length === 1 ? 'alumno por sortear' : 'alumnos por sortear'}</p></div><progress max={game.roster.length} value={completed} aria-label="Turnos completados en la ronda" aria-valuetext={`${completed} de ${game.roster.length} turnos completados`} /></div></div>
        <div className="play-layout"><section className="anatomy-panel" aria-labelledby="mandible-view-title"><header className="panel-heading"><div><h2 id="mandible-view-title">{view.title}</h2><span>{MANDIBLE_DATA.views.findIndex(item => item.id === view.id) + 1} de {MANDIBLE_DATA.views.length} vistas</span></div><button type="button" className="button image-control" disabled={drawing || !imageReady} onClick={() => { cancelDrag(); setModal('image'); }}>Ampliar imagen</button></header>
          <div className="image-space"><div className="anatomy-stage" style={crop.stage}><div className="image-clip"><img src={MANDIBLE_DATA.image} style={crop.image} alt="Mandíbula sin nombres. Responde el señalamiento resaltado." draggable={false} onLoad={() => { setImageReady(true); setImageFailed(false); }} onError={() => { setImageReady(false); setImageFailed(true); }} /></div>{!imageReady && !imageFailed && <p className="image-loading" role="status">Cargando lámina…</p>}{imageReady && current && question && <button ref={targetRef} type="button" className={`drop-target${current.answer ? ' has-answer' : ''}${result === 'correct' ? ' is-correct' : ''}${result === 'incorrect' ? ' is-incorrect' : ''}${overTarget ? ' is-over' : ''}`} style={targetStyle(question)} aria-label={targetLabel} disabled={!!result || drawing || !imageReady} onClick={() => selectedLabel ? placeLabel(selectedLabel) : setAnnouncement('Primero elige una etiqueta de las opciones.')}><span>{result === 'correct' ? '✓' : result === 'incorrect' ? '×' : current.answer ? '•' : '?'}</span></button>}</div></div>
          <div className={`placement-area${!current?.answer ? ' is-empty' : ''}`}><span className="placement-caption">Etiqueta colocada</span><p>{result === 'absent' ? 'Ausente' : current?.answer || (current ? 'Coloca aquí tu respuesta desde las opciones.' : 'Selecciona un alumno para empezar.')}</p></div></section>
          <section className="turn-panel" aria-labelledby="mandible-student-name"><div className="student-heading"><p className="eyebrow">{drawing ? 'Sorteando alumno' : game.demo ? 'Turno de · ejemplo' : 'Turno de'}</p><h2 id="mandible-student-name" className={drawing ? 'is-drawing' : undefined}>{drawing && candidate ? candidate : studentName}</h2></div><p className="turn-instruction">{imageFailed ? 'La imagen no se pudo cargar. Recarga la página antes de responder.' : !current ? 'El sorteo elegirá un alumno de la lista.' : result ? 'Turno registrado.' : 'Arrastra la etiqueta correcta al círculo resaltado.'}</p>
            <div className="options" role="group" aria-label="Etiquetas anatómicas">{current?.options.map((label, index) => <button key={label} ref={index === 0 ? firstOptionRef : undefined} type="button" className={`option${selectedLabel === label ? ' is-selected' : ''}${current.answer === label ? ' is-placed' : ''}${result && result !== 'absent' && label === question?.label ? ' was-correct' : ''}${result === 'incorrect' && current.answer === label ? ' was-incorrect' : ''}`} disabled={!!result || drawing || !imageReady} aria-pressed={selectedLabel === label} onPointerDown={event => pointerDown(event, label)} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={cancelDrag} onLostPointerCapture={cancelDrag} onClick={() => { if (Date.now() >= ignoreClickUntil.current) chooseLabel(label); }}>{label}</button>)}</div>
            {result && <div className={`feedback ${result}`} role="status"><strong>{result === 'correct' ? 'Correcto · 1 punto' : result === 'incorrect' ? 'Respuesta incorrecta · 0 puntos' : 'Ausencia registrada'}</strong><p>{result === 'correct' ? question?.label : result === 'incorrect' ? `Corresponde a ${question?.label.toLocaleLowerCase('es')}.` : 'Podrá participar en la siguiente ronda.'}</p></div>}
            <div className="turn-actions">{current && !result ? <><button type="button" className="button primary wide" disabled={!current.answer || drawing || !imageReady} onClick={() => grade()}>Confirmar respuesta</button><button type="button" className="button quiet wide" disabled={drawing} onClick={() => grade(true)}>Marcar ausente</button></> : <button ref={drawButtonRef} type="button" className="button primary wide" disabled={drawing} onClick={drawStudent}>{current ? game.remaining.length ? 'Siguiente alumno' : 'Ver resultados de la ronda' : 'Sortear alumno'}</button>}</div>{current && !result && <p className="interaction-help">También puedes tocar una etiqueta y después el círculo.</p>}
          </section></div><p className={`storage-status${storageAvailable ? '' : ' warning'}`} role="status">{storageMessage}</p>
      </section>}
      <p className="visually-hidden" role="status" aria-live="polite">{announcement}</p>
    </div>
    <GameDialog open={modal === 'results'} title="Resultados" onClose={() => setModal(null)}><header className="dialog-heading"><div><h2>Resultados</h2><p>Acumulado de {game?.round} {game?.round === 1 ? 'ronda' : 'rondas'}{game?.demo ? ' · Ejemplo' : ''}</p></div><button type="button" className="button quiet" aria-label="Cerrar resultados" onClick={() => setModal(null)}>Cerrar</button></header>{game && <ResultsTable game={game} />}<div className="dialog-actions"><button type="button" className="button primary" disabled={!game?.history.length} onClick={downloadResults}>Descargar CSV</button></div><p className="privacy-note">Los puntos corresponden a aciertos. Las respuestas pendientes y ausencias no suman intentos.</p></GameDialog>
    <GameDialog open={modal === 'replace'} title="Iniciar una nueva sesión" className="session-dialog" onClose={() => { setModal(null); setReplacement(null); }}><h2>Iniciar una nueva sesión</h2><p>La nueva sesión reemplazará la lista y los resultados actuales en este navegador. Puedes cancelar y descargar los resultados antes de continuar.</p><div className="dialog-actions"><button type="button" className="button secondary" onClick={() => { setModal(null); setReplacement(null); }}>Conservar sesión actual</button><button type="button" className="button primary" onClick={() => { const pending = replacement; if (pending) startSession(pending.names, pending.demo, true); }}>Iniciar nueva sesión</button></div></GameDialog>
    <GameDialog open={modal === 'image'} title={view.title} className="image-dialog" onClose={() => setModal(null)}><header className="dialog-heading"><h2>{view.title}</h2><button type="button" className="button image-control" onClick={() => setModal(null)}>Cerrar imagen</button></header><div className="zoom-viewport"><div className="anatomy-stage enlarged-stage" style={crop.stage}><div className="image-clip"><img src={MANDIBLE_DATA.image} style={crop.image} alt="Vista ampliada de la mandíbula con el señalamiento del turno actual." draggable={false} /></div>{question && <span className="drop-target enlarged-target" style={targetStyle(question)} aria-label="Señalamiento del turno actual">?</span>}</div></div></GameDialog>
    {ghost && createPortal(<div className="mandible-drag-ghost" style={{ left: ghost.x, top: ghost.y }}>{ghost.label}</div>, document.body)}
  </div>;
}

export default function MandibleGamePage() {
  const { user } = useAuth();
  return user ? <MandibleGame key={user.id} ownerId={user.id} /> : null;
}
