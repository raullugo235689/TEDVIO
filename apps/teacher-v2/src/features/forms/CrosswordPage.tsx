import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { supabase } from '../../core/supabase';
import { useAuth } from '../auth/AuthProvider';
import { EmptyState, ErrorPanel, LoadingScreen, PageHeader, SectionCard } from '../../shared/components';
import { ActionDialog } from '../../shared/ActionDialog';
import './crossword.css';

type Direction = 'across' | 'down';
type CrosswordEntry = {
  id: string; number: number; direction: Direction; row: number; col: number;
  length: number; clue: string;
};
type CrosswordActivity = {
  id: string; code: string; title: string; instructions: string;
  rows: number; cols: number; entries: CrosswordEntry[];
};
type CrosswordAttempt = {
  id: string; status: 'in_progress' | 'submitted'; answers: Record<string, string>;
  display_name?: string; declared_group?: string;
  score?: number | null; max_score?: number; percentage?: number | null;
  submitted_at?: string | null;
};
type TeacherActivity = {
  id: string; code: string; title: string; created_at: string; attempts: number;
};
type TeacherResult = {
  id: string; display_name: string; declared_group: string; status: string;
  score: number | null; max_score: number; percentage: number | null;
  started_at: string; submitted_at: string | null;
};

type AttemptAction = {
  kind: 'group' | 'delete';
  activityId: string;
  result: TeacherResult;
};

const storageKey = (code: string) => `tedvio:crossword:${code}:session:v1`;
const draftKey = (code: string, token: string) => `${storageKey(code)}:${token}:pending:v1`;
function saveLocalDraft(code: string, token: string, grid: Record<string, string>) {
  try { localStorage.setItem(draftKey(code, token), JSON.stringify({ version: 1, grid })); }
  catch { /* El alumno mantiene las letras en esta pestaña si Storage no está disponible. */ }
}
function restoreLocalDraft(code: string, token: string): Record<string, string> | null {
  try {
    const raw = localStorage.getItem(draftKey(code, token));
    if (!raw) return null;
    const value = JSON.parse(raw);
    if (value?.version !== 1 || !value.grid || typeof value.grid !== 'object' || Array.isArray(value.grid)) return null;
    return Object.fromEntries(Object.entries(value.grid).filter(([key, letter]) =>
      /^\d+-\d+$/.test(key) && typeof letter === 'string' && /^[A-Z0-9]?$/.test(letter),
    )) as Record<string, string>;
  } catch { return null; }
}
function clearLocalDraftIfSaved(code: string, token: string, savedGrid: Record<string, string>) {
  const existing = restoreLocalDraft(code, token);
  if (existing && JSON.stringify(existing) === JSON.stringify(savedGrid)) {
    try { localStorage.removeItem(draftKey(code, token)); } catch { /* No afecta el guardado confirmado. */ }
  }
}

const coord = (row: number, col: number) => `${row}-${col}`;

function errorMessage(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) return String(error.message);
  return String(error || '');
}

function cleanError(error: unknown): string {
  const message = errorMessage(error);
  if (message.includes('CROSSWORD_DUPLICATE_STUDENT')) return 'Ya existe un intento para este nombre y grupo. Reanuda desde el navegador donde comenzaste.';
  if (message.includes('CROSSWORD_NOT_OPEN')) return 'Esta actividad no está disponible en este momento.';
  if (message.includes('CROSSWORD_ATTEMPT_NOT_FOUND')) return 'No encontramos tu intento guardado en este dispositivo.';
  if (message.includes('CROSSWORD_ALREADY_SUBMITTED')) return 'Este crucigrama ya fue entregado.';
  if (message.includes('CROSSWORD_INVALID_GROUP')) return 'Selecciona el grupo 5A o 5B.';
  if (message.includes('CROSSWORD_NAME_REQUIRED')) return 'Escribe tu nombre completo.';
  return message || 'No se pudo completar la operación. Inténtalo nuevamente.';
}

function restoreGrid(entries: CrosswordEntry[], answers: Record<string, string> = {}): Record<string, string> {
  const result: Record<string, string> = {};
  for (const entry of entries) {
    const word = String(answers[entry.id] || '');
    for (let i = 0; i < entry.length; i += 1) {
      const row = entry.row + (entry.direction === 'down' ? i : 0);
      const col = entry.col + (entry.direction === 'across' ? i : 0);
      const letter = word[i] || '';
      if (/^[A-Z0-9]$/i.test(letter)) result[coord(row, col)] = letter.toUpperCase();
    }
  }
  return result;
}

function answersFromGrid(entries: CrosswordEntry[], grid: Record<string, string>): Record<string, string> {
  return Object.fromEntries(entries.map(entry => {
    let value = '';
    for (let i = 0; i < entry.length; i += 1) {
      const row = entry.row + (entry.direction === 'down' ? i : 0);
      const col = entry.col + (entry.direction === 'across' ? i : 0);
      value += grid[coord(row, col)] || ' ';
    }
    return [entry.id, value];
  }));
}

function readableDate(value?: string | null): string {
  if (!value) return '—';
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date.toLocaleString('es-MX', { dateStyle: 'medium', timeStyle: 'short' }) : '—';
}

export function CrosswordPage() {
  const { user } = useAuth();
  const [activities, setActivities] = useState<TeacherActivity[]>([]);
  const [selected, setSelected] = useState<string>('');
  const [results, setResults] = useState<TeacherResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [shareUrl, setShareUrl] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const [action, setAction] = useState<AttemptAction | null>(null);
  const [targetGroup, setTargetGroup] = useState('');
  const [actionError, setActionError] = useState('');
  const actionPending = useRef(false);

  const loadActivities = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const { data, error: rpcError } = await supabase.rpc('v2_crossword_teacher_list');
      if (rpcError) throw rpcError;
      const rows = Array.isArray(data) ? data : (data as { activities?: TeacherActivity[] } | null)?.activities || [];
      setActivities(rows as TeacherActivity[]);
    } catch (caught) {
      setError(cleanError(caught));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { if (user) void loadActivities(); }, [user, loadActivities]);

  async function importActivity(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    setBusy(true); setError(''); setNotice(''); setShareUrl('');
    try {
      const payload: unknown = JSON.parse(await file.text());
      if (!payload || typeof payload !== 'object') throw new Error('El archivo no contiene una actividad válida.');
      const candidate = payload as { version?: number; title?: string; grid?: { rows?: number; cols?: number }; entries?: unknown[] };
      if (candidate.version !== 1 || !candidate.grid || !Array.isArray(candidate.entries) || candidate.entries.length < 10 || candidate.entries.length > 60) {
        throw new Error('Importa un crucigrama versión 1 de 10 a 60 conceptos.');
      }
      const { data, error: rpcError } = await supabase.rpc('v2_crossword_create', { p_payload: payload });
      if (rpcError) throw rpcError;
      const created = data as { id: string; code: string; title: string };
      const url = `${window.location.origin}/teacher-v2/#/crossword/${created.code}`;
      setShareUrl(url);
      setNotice(`Actividad publicada: ${created.title}. Ya puedes compartir el enlace con 5A y 5B.`);
      if (fileRef.current) fileRef.current.value = '';
      await loadActivities();
    } catch (caught) {
      setError(cleanError(caught));
    } finally {
      setBusy(false);
    }
  }

  async function refreshResults(activityId: string) {
    const { data, error: rpcError } = await supabase.rpc('v2_crossword_results', { p_activity_id: activityId });
    if (rpcError) throw rpcError;
    const rows: TeacherResult[] = Array.isArray(data) ? data : (data as { results?: TeacherResult[] } | null)?.results || [];
    setResults(rows);
    setActivities(current => current.map(activity => activity.id === activityId ? { ...activity, attempts: rows.length } : activity));
  }

  async function loadResults(activityId: string) {
    if (selected !== activityId) setResults([]);
    setSelected(activityId); setError(''); setNotice(''); setBusy(true);
    try {
      await refreshResults(activityId);
    } catch (caught) {
      setError(cleanError(caught));
    } finally { setBusy(false); }
  }

  function openAction(kind: AttemptAction['kind'], result: TeacherResult) {
    setTargetGroup(result.declared_group);
    setActionError('');
    setError('');
    setNotice('');
    setAction({ kind, result, activityId: selected });
  }

  async function confirmAction() {
    if (!action || actionPending.current) return;
    const { kind, activityId, result } = action;
    if (kind === 'group' && (targetGroup === result.declared_group || !['5A', '5B'].includes(targetGroup))) return;
    actionPending.current = true;
    setBusy(true);
    setActionError('');
    try {
      const ids = { p_activity_id: activityId, p_attempt_id: result.id };
      const response = kind === 'group'
        ? await supabase.rpc('v2_crossword_set_attempt_group', { ...ids, p_group: targetGroup })
        : await supabase.rpc('v2_crossword_delete_attempt', ids);
      if (response.error) throw response.error;
      if (kind === 'group') {
        setResults(rows => rows.map(row => row.id === result.id ? { ...row, declared_group: targetGroup } : row));
        setNotice(`Grupo de ${result.display_name} actualizado a ${targetGroup}.`);
      } else {
        setResults(rows => rows.filter(row => row.id !== result.id));
        setActivities(rows => rows.map(activity => activity.id === activityId ? { ...activity, attempts: Math.max(0, activity.attempts - 1) } : activity));
        setNotice(`Se eliminó el intento de ${result.display_name} del grupo ${result.declared_group}.`);
      }
      setAction(null);
      try { await refreshResults(activityId); }
      catch { setError('El cambio se guardó. Vuelve a abrir los resultados para actualizar la lista completa.'); }
    } catch (caught) {
      const message = errorMessage(caught);
      if (message.includes('CROSSWORD_DUPLICATE_STUDENT')) {
        setActionError(`Ya existe otro intento de este alumno en ${targetGroup}. Revisa ambos registros antes de cambiar el grupo.`);
      } else if (message.includes('CROSSWORD_ATTEMPT_NOT_FOUND')) {
        setAction(null);
        setError('Este intento ya no está disponible. Vuelve a consultar los resultados.');
        try { await refreshResults(activityId); } catch { /* The refresh button remains available. */ }
      } else {
        setActionError('No se pudo confirmar el cambio. Consulta los resultados antes de volver a intentarlo.');
      }
    } finally {
      actionPending.current = false;
      setBusy(false);
    }
  }

  if (loading) return <LoadingScreen label="Preparando crucigramas…" />;

  return (
    <div className="view-stack crossword-teacher">
      <PageHeader eyebrow="TEDVIO · EVALUACIÓN ACTIVA" title="Crucigramas" detail="Actividades interactivas con registro individual, guardado de avances y calificación automática." />
      {error ? <ErrorPanel title="No se pudo completar la operación" detail={error} /> : null}
      {notice ? <div className="cw-notice" role="status">{notice}</div> : null}
      <SectionCard className="cw-section-card">
        <div className="cw-section-heading"><h2>Publicar crucigrama</h2><p>Importa el archivo de actividad. La clave se envía directamente al servidor y no se incorpora al material que recibe el alumno.</p></div>
        <div className="cw-import">
          <div>
            <b>Farmacocinética · Regímenes posológicos</b>
            <p>10 a 60 conceptos · Nombre completo · Grupo 5A o 5B · Un intento por nombre y grupo.</p>
            <label className="cw-file-label" htmlFor="cw-file">Archivo de actividad (.json)</label>
            <input ref={fileRef} id="cw-file" type="file" accept=".json,application/json" disabled={busy} onChange={event => void importActivity(event)} />
          </div>
          <button type="button" className="button primary" disabled={busy} onClick={() => fileRef.current?.click()}>{busy ? 'Procesando…' : 'Importar y publicar'}</button>
        </div>
        {shareUrl ? <div className="cw-share"><span>Enlace para los alumnos</span><a href={shareUrl} target="_blank" rel="noreferrer">{shareUrl}</a><button type="button" className="button secondary compact" onClick={() => void navigator.clipboard?.writeText(shareUrl)}>Copiar enlace</button></div> : null}
      </SectionCard>
      <SectionCard className="cw-section-card">
        <div className="cw-section-heading"><h2>Actividades publicadas</h2><p>Consulta los intentos registrados y sus resultados.</p></div>
        {!activities.length ? <EmptyState icon="exam" title="Todavía no hay crucigramas" detail="Importa el archivo de actividad para publicar el primero." /> : (
          <div className="cw-activity-list">
            {activities.map(activity => <article key={activity.id} className={selected === activity.id ? 'selected' : ''}>
              <div><b>{activity.title}</b><small>Código {activity.code} · {activity.attempts} intento(s) · {readableDate(activity.created_at)}</small></div>
              <button type="button" className="button secondary compact" disabled={busy} onClick={() => void loadResults(activity.id)}>Ver resultados</button>
            </article>)}
          </div>
        )}
        {selected ? <div className="cw-results">
          <div className="cw-results-heading"><h3>Resultados</h3><button type="button" className="button ghost compact" disabled={busy} onClick={() => { setSelected(''); setResults([]); }}>Cerrar</button></div>
          {!results.length ? <p className="cw-muted">{busy ? 'Consultando intentos…' : 'No hay intentos registrados en esta actividad.'}</p> : <div className="cw-table-wrap"><table className="cw-table"><thead><tr><th>Alumno</th><th>Grupo</th><th>Estado</th><th>Aciertos</th><th>Calificación</th><th>Entrega</th><th>Acciones</th></tr></thead><tbody>
            {results.map(result => (
              <tr key={result.id}>
                <td data-label="Alumno">{result.display_name}</td>
                <td data-label="Grupo">{result.declared_group}</td>
                <td data-label="Estado">{result.status === 'submitted' ? 'Finalizado' : 'En proceso'}</td>
                <td data-label="Aciertos">{result.status === 'submitted' ? `${result.score ?? 0}/${result.max_score}` : '—'}</td>
                <td data-label="Calificación">{result.percentage == null ? '—' : `${Number(result.percentage).toFixed(1)}%`}</td>
                <td data-label="Entrega">{readableDate(result.submitted_at)}</td>
                <td><div className="cw-attempt-actions">
                  <button type="button" className="button secondary compact" disabled={busy} aria-label={`Cambiar grupo de ${result.display_name}, ${result.declared_group}`} onClick={() => openAction('group', result)}>Cambiar grupo</button>
                  <button type="button" className="button ghost compact cw-delete-attempt" disabled={busy} aria-label={`Eliminar intento de ${result.display_name}, ${result.declared_group}`} onClick={() => openAction('delete', result)}>Eliminar intento</button>
                </div></td>
              </tr>
            ))}
          </tbody></table></div>}
        </div> : null}
      </SectionCard>
      {action ? (
        <ActionDialog
          eyebrow="TEDVIO · Crucigramas"
          title={action.kind === 'group' ? 'Cambiar grupo' : '¿Eliminar este intento?'}
          detail={action.kind === 'group'
            ? `${action.result.display_name} está en el grupo ${action.result.declared_group}.`
            : `Se eliminará de forma permanente el intento de ${action.result.display_name} del grupo ${action.result.declared_group}, con sus respuestas y calificación. El alumno podrá comenzar de nuevo.`}
          confirmLabel={action.kind === 'group' ? 'Guardar grupo' : 'Eliminar intento'}
          danger={action.kind === 'delete'} busy={busy} error={actionError}
          confirmDisabled={action.kind === 'group' && targetGroup === action.result.declared_group}
          onConfirm={() => void confirmAction()} onDismiss={() => setAction(null)}>
          {action.kind === 'group' ? (
            <label className="cw-correct-group">Grupo correcto
              <select value={targetGroup} disabled={busy} onChange={event => { setTargetGroup(event.target.value); setActionError(''); }}>
                <option value="5A">5A</option><option value="5B">5B</option>
              </select>
            </label>
          ) : null}
        </ActionDialog>
      ) : null}
      <p className="cw-footnote">Los nombres y grupos son declarados por el alumno; no sustituyen una validación de identidad o matrícula contra el padrón institucional.</p>
    </div>
  );
}

export function RespondCrosswordPage() {
  const { code = '' } = useParams<{ code: string }>();
  return <StudentCrossword key={code} code={code.toUpperCase().trim()} />;
}

function StudentCrossword({ code }: { code: string }) {
  const [activity, setActivity] = useState<CrosswordActivity | null>(null);
  const [attempt, setAttempt] = useState<CrosswordAttempt | null>(null);
  const [name, setName] = useState('');
  const [group, setGroup] = useState('');
  const [token, setToken] = useState('');
  const currentTokenRef = useRef('');
  const [grid, setGrid] = useState<Record<string, string>>({});
  const latestGrid = useRef<Record<string, string>>({});
  const [dirty, setDirty] = useState(false);
  const [loading, setLoading] = useState(true);
  const [starting, setStarting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [activeClue, setActiveClue] = useState<string | null>(null);
  const inputRefs = useRef<Record<string, HTMLInputElement | null>>({});
  const saveQueue = useRef<Promise<unknown>>(Promise.resolve());
  const cells = useMemo(() => {
    const occupied = new Map<string, number>();
    const numbers = new Map<string, number>();
    for (const entry of activity?.entries || []) {
      const start = coord(entry.row, entry.col);
      if (!numbers.has(start)) numbers.set(start, entry.number);
      for (let i = 0; i < entry.length; i += 1) {
        const row = entry.row + (entry.direction === 'down' ? i : 0);
        const col = entry.col + (entry.direction === 'across' ? i : 0);
        occupied.set(coord(row, col), (occupied.get(coord(row, col)) || 0) + 1);
      }
    }
    return { occupied, numbers };
  }, [activity]);
  const activeCells = useMemo(() => {
    const entry = activity?.entries.find(item => item.id === activeClue);
    if (!entry) return new Set<string>();
    return new Set(Array.from({ length: entry.length }, (_, i) => coord(
      entry.row + (entry.direction === 'down' ? i : 0),
      entry.col + (entry.direction === 'across' ? i : 0),
    )));
  }, [activity, activeClue]);
  const across = useMemo(() => (activity?.entries || []).filter(entry => entry.direction === 'across').sort((a,b)=>a.number-b.number), [activity]);
  const down = useMemo(() => (activity?.entries || []).filter(entry => entry.direction === 'down').sort((a,b)=>a.number-b.number), [activity]);

  const returnToRegistration = useCallback((expiredToken: string) => {
    if (currentTokenRef.current !== expiredToken) return;
    currentTokenRef.current = '';
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey(code)) || 'null') as { token?: string } | null;
      if (saved?.token === expiredToken) localStorage.removeItem(storageKey(code));
    } catch { /* The in-memory token is also cleared. */ }
    setToken('');
    setAttempt(null);
    latestGrid.current = {};
    setGrid({});
    setDirty(false);
    setActiveClue(null);
    setNotice('');
    setError('El intento anterior ya no está disponible. Verifica tu nombre y grupo para comenzar uno nuevo.');
  }, [code]);

  const refreshAttempt = useCallback(async (currentToken: string) => {
    const { data, error: rpcError } = await supabase.rpc('v2_crossword_state', { p_token: currentToken });
    if (rpcError) throw rpcError;
    const state = data as { attempt: CrosswordAttempt; activity: CrosswordActivity };
    setActivity(state.activity);
    setAttempt(state.attempt);
    setName(state.attempt.display_name || '');
    setGroup(state.attempt.declared_group || '');
    const confirmed = restoreGrid(state.activity.entries, state.attempt.answers || {});
    const pending = state.attempt.status === 'in_progress' ? restoreLocalDraft(code, currentToken) : null;
    const recovered = pending || confirmed;
    latestGrid.current = recovered;
    setGrid(recovered);
    setDirty(Boolean(pending));
    if (pending) setNotice('Recuperamos letras pendientes de confirmar. El guardado se reintentará.');
    else if (state.attempt.status === 'submitted') {
      try { localStorage.removeItem(draftKey(code, currentToken)); } catch { /* No afecta el estado enviado. */ }
    }
  }, [code]);

  useEffect(() => {
    let alive = true;
    (async () => {
      setLoading(true); setError('');
      try {
        const { data, error: rpcError } = await supabase.rpc('v2_crossword_public_activity', { p_code: code });
        if (rpcError) throw rpcError;
        if (!data) throw new Error('No encontramos esta actividad.');
        if (!alive) return;
        setActivity(data as CrosswordActivity);
        try {
          const raw = localStorage.getItem(storageKey(code));
          if (raw) {
            const stored = JSON.parse(raw) as { token?: string; name?: string; group?: string };
            if (stored.token && /^[a-f\d-]{36}$/i.test(stored.token)) {
              currentTokenRef.current = stored.token;
              setToken(stored.token); setName(stored.name || ''); setGroup(stored.group || '');
              try {
                await refreshAttempt(stored.token);
              } catch (caught) {
                if (errorMessage(caught).includes('CROSSWORD_ATTEMPT_NOT_FOUND')) returnToRegistration(stored.token);
                else if (alive) setError(cleanError(caught));
              }
            }
          }
        } catch { /* El alumno puede comenzar un intento nuevo si no existe un acceso recuperable. */ }
      } catch (caught) {
        if (alive) setError(cleanError(caught));
      } finally { if (alive) setLoading(false); }
    })();
    return () => { alive = false; };
  }, [code, refreshAttempt, returnToRegistration]);

  const saveCurrent = useCallback(async (currentToken: string, currentGrid: Record<string, string>) => {
    if (!activity) return;
    setSaving(true);
    const operation = saveQueue.current.catch(() => undefined).then(async () => {
      const { error: rpcError } = await supabase.rpc('v2_crossword_save', {
        p_token: currentToken,
        p_answers: answersFromGrid(activity.entries, currentGrid),
      });
      if (rpcError) throw rpcError;
    });
    saveQueue.current = operation;
    try {
      await operation;
      if (currentTokenRef.current !== currentToken) return;
      clearLocalDraftIfSaved(code, currentToken, currentGrid);
      if (JSON.stringify(latestGrid.current) === JSON.stringify(currentGrid)) {
        setDirty(false);
        setNotice('Avance guardado y confirmado.');
      }
      setError('');
    } catch (caught) {
      if (errorMessage(caught).includes('CROSSWORD_ATTEMPT_NOT_FOUND')) returnToRegistration(currentToken);
      else setError('No se pudo confirmar el guardado. Tus letras siguen en este dispositivo. Reintenta cuando tengas conexión.');
      throw caught;
    }
    finally { setSaving(false); }
  }, [activity, code, returnToRegistration]);

  useEffect(() => {
    if (!dirty || !token || !attempt || attempt.status !== 'in_progress' || !activity || submitting) return undefined;
    const timer = window.setTimeout(() => { void saveCurrent(token, grid).catch(() => undefined); }, 700);
    return () => window.clearTimeout(timer);
  }, [dirty, token, attempt, activity, grid, saveCurrent, submitting]);

  async function startAttempt(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(''); setStarting(true);
    const normalizedName = name.trim().replace(/\s+/g, ' ');
    const currentGroup = group.trim().toUpperCase();
    if (normalizedName.length < 5 || !currentGroup) {
      setError('Escribe tu nombre completo y selecciona tu grupo.');
      setStarting(false); return;
    }
    const newToken = token || crypto.randomUUID();
    currentTokenRef.current = newToken;
    setToken(newToken);
    try {
      try { localStorage.setItem(storageKey(code), JSON.stringify({ token: newToken, name: normalizedName, group: currentGroup })); } catch { /* La sesión sigue funcionando mientras esta pestaña permanezca abierta. */ }
      const { data, error: rpcError } = await supabase.rpc('v2_crossword_start', {
        p_code: code, p_name: normalizedName, p_group: currentGroup, p_token: newToken,
      });
      if (rpcError) throw rpcError;
      const state = data as { attempt: CrosswordAttempt; activity: CrosswordActivity };
      setActivity(state.activity); setAttempt(state.attempt);
      setName(state.attempt.display_name || normalizedName); setGroup(state.attempt.declared_group || currentGroup);
      const confirmed = restoreGrid(state.activity.entries, state.attempt.answers || {});
      latestGrid.current = confirmed;
      setGrid(confirmed);
      setDirty(false);
      setNotice('Tu intento quedó registrado. Puedes continuar cuando quieras desde este dispositivo.');
    } catch (caught) { setError(cleanError(caught)); }
    finally { setStarting(false); }
  }

  function changeCell(key: string, value: string) {
    const letter = value.toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^A-Z0-9]/g, '').slice(-1);
    const next = { ...latestGrid.current, [key]: letter };
    latestGrid.current = next;
    setGrid(next);
    if (token) saveLocalDraft(code, token, next);
    setDirty(true);
    setNotice('');
  }

  function focusClue(entry: CrosswordEntry) {
    setActiveClue(entry.id);
    inputRefs.current[coord(entry.row, entry.col)]?.focus();
  }

  async function submitAttempt() {
    if (!token || !activity || !attempt || attempt.status !== 'in_progress') return;
    setSubmitting(true); setError('');
    try {
      await saveCurrent(token, grid);
      const { data, error: rpcError } = await supabase.rpc('v2_crossword_submit', { p_token: token });
      if (rpcError) throw rpcError;
      const result = data as CrosswordAttempt;
      setAttempt(current => ({ ...(current || attempt), ...result, status: 'submitted' }));
      setDirty(false);
      try { localStorage.removeItem(draftKey(code, token)); } catch { /* Cleanup is optional. */ }
      setNotice('Entrega registrada. La clave de respuestas no se muestra en la actividad del alumno.');
    } catch (caught) {
      if (errorMessage(caught).includes('CROSSWORD_ATTEMPT_NOT_FOUND')) returnToRegistration(token);
      else {
        // A lost submit acknowledgement is not proof that the server failed.
        // Re-read the state before inviting a second submission.
        try {
          const { data, error: stateError } = await supabase.rpc('v2_crossword_state', { p_token: token });
          if (stateError) throw stateError;
          const latest = data as { attempt: CrosswordAttempt; activity: CrosswordActivity };
          if (latest.attempt.status === 'submitted') {
            setAttempt(latest.attempt);
            setDirty(false);
            try { localStorage.removeItem(draftKey(code, token)); } catch { /* Optional local cleanup. */ }
            setNotice('Entrega confirmada por el servidor. Tu resultado está registrado.');
            return;
          }
        } catch { /* Estado incierto: el alumno puede reintentar tras consultar. */ }
        setError('No se pudo verificar la entrega. Tus respuestas siguen en este dispositivo. Comprueba la conexión y consulta el estado antes de volver a entregar.');
      }
    } finally { setSubmitting(false); }
  }

  if (loading) return <LoadingScreen label="Abriendo crucigrama…" />;

  if (error && !activity) return <main className="cw-student-shell"><div className="cw-student-card"><h1>No pudimos abrir el crucigrama</h1><p>{error}</p><Link className="button secondary" to="/">Volver a TEDVIO</Link></div></main>;

  if (!activity) return <main className="cw-student-shell"><div className="cw-student-card"><h1>Actividad no disponible</h1><p>Verifica el enlace compartido por tu docente.</p></div></main>;

  if (!attempt) return <main className="cw-student-shell">
    <section className="cw-student-card cw-start-card">
      <span className="cw-kicker">TEDVIO · FARMACOCINÉTICA</span>
      <h1>{activity.title}</h1>
      <p>{activity.instructions || 'Resuelve el crucigrama y guarda tu avance antes de entregar.'}</p>
      <form onSubmit={event => void startAttempt(event)} className="cw-start-form">
        <label>Nombre completo<input value={name} onChange={event=>setName(event.target.value)} autoComplete="name" maxLength={120} required placeholder="Escribe nombre y apellidos" /></label>
        <label>Grupo<select value={group} onChange={event=>setGroup(event.target.value)} required><option value="">Selecciona tu grupo</option><option value="5A">5A</option><option value="5B">5B</option></select></label>
        {error ? <p className="cw-error" role="alert">{error}</p> : null}
        <button className="button primary wide" type="submit" disabled={starting}>{starting ? 'Registrando…' : 'Comenzar actividad'}</button>
      </form>
      <small>Se registra un intento por nombre completo y grupo. Conserva el mismo navegador para reanudar tu actividad.</small>
    </section>
  </main>;

  const completed = attempt.status === 'submitted';
  return <main className="cw-student-shell">
    <header className="cw-student-header">
      <div><span className="cw-kicker">TEDVIO · FARMACOCINÉTICA</span><h1>{activity.title}</h1><p>{name} · Grupo {group}</p></div>
      <div className="cw-student-status">{completed ? 'Entregado' : saving ? 'Guardando…' : dirty ? 'Guardado pendiente' : 'Avance confirmado'}</div>
    </header>
    {error ? <div className="cw-error" role="alert">{error}</div> : null}
    {notice ? <div className="cw-notice" role="status">{notice}</div> : null}
    {completed ? <section className="cw-student-card cw-score-card">
      <span className="cw-kicker">RESULTADO REGISTRADO</span>
      <strong>{Number(attempt.percentage ?? 0).toFixed(1)}%</strong>
      <p>{attempt.score ?? 0} de {attempt.max_score ?? activity.entries.length} respuestas correctas</p>
      <small>Tu entrega quedó registrada. La solución completa permanece disponible únicamente para el docente.</small>
    </section> : <>
      <section className="cw-student-card">
        <div className="cw-board-heading"><div><b>Cuadrícula</b><small>Escribe una letra en cada casilla. Las casillas compartidas se actualizan en ambas palabras.</small></div><span>{Object.values(grid).filter(Boolean).length} letras</span></div>
        <div className="cw-grid-scroll"><div className="cw-grid" style={{ gridTemplateColumns: `repeat(${activity.cols}, 25px)` }}>
          {Array.from({ length: activity.rows * activity.cols }, (_, index) => {
            const row = Math.floor(index / activity.cols); const col = index % activity.cols; const key = coord(row,col);
            if (!cells.occupied.has(key)) return <span className="cw-grid-blank" key={key} />;
            return <label className={activeCells.has(key) ? 'cw-grid-cell active' : 'cw-grid-cell'} key={key}>
              {cells.numbers.has(key) ? <small>{cells.numbers.get(key)}</small> : null}
              <input ref={element=>{inputRefs.current[key]=element;}} aria-label={`Fila ${row+1}, columna ${col+1}`} value={grid[key] || ''} maxLength={1} disabled={completed || submitting} autoCapitalize="characters" autoCorrect="off" spellCheck={false} onChange={event=>changeCell(key,event.target.value)} />
            </label>;
          })}
        </div></div>
      </section>
      <div className="cw-clues-grid">
        <section className="cw-student-card"><h2>Horizontales</h2>{across.map(entry=><button type="button" key={entry.id} className={activeClue===entry.id?'cw-clue active':'cw-clue'} onClick={()=>focusClue(entry)}><b>{entry.number}.</b><span>{entry.clue}</span><small>{entry.length} letras</small></button>)}</section>
        <section className="cw-student-card"><h2>Verticales</h2>{down.map(entry=><button type="button" key={entry.id} className={activeClue===entry.id?'cw-clue active':'cw-clue'} onClick={()=>focusClue(entry)}><b>{entry.number}.</b><span>{entry.clue}</span><small>{entry.length} letras</small></button>)}</section>
      </div>
      <div className="cw-submit-bar"><span>{saving ? 'Sincronizando avance…' : dirty ? 'Tus letras están guardadas en este dispositivo, pendientes de confirmar en TEDVIO.' : 'Avance confirmado por TEDVIO.'}</span>{dirty && !saving ? <button type="button" className="button secondary" onClick={() => void saveCurrent(token, grid).catch(() => undefined)}>Reintentar guardado</button> : null}<button type="button" className="button primary" disabled={submitting || saving} onClick={()=>{if(window.confirm('¿Entregar el crucigrama? Después de entregar ya no podrás modificar tus respuestas.')) void submitAttempt();}}>{submitting ? 'Entregando…' : 'Entregar actividad'}</button></div>
    </>}
    <footer className="cw-student-footer">TEDVIO · Actividad individual · No cierres el navegador hasta confirmar tu entrega.</footer>
  </main>;
}
