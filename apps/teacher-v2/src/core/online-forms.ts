import type { User } from '@supabase/supabase-js';
import { supabase, createIsolatedSupabaseClient } from './supabase';
import { fetchAllPages } from './data-pages';
import type { BankQuestion } from './bank';
import type { GroupRecord } from './types';
import {
  compatibleOnlineFormQuestion, onlineFormDraftPayload, onlineFormSettingsFromForm, onlineFormSettingsPayload, normalizeOnlineFormState,
  type OnlineForm, type OnlineFormDetail, type OnlineFormDraft, type OnlineFormMeta,
  type OnlineFormResults, type OnlineFormsWorkspace, type RawOnlineFormState,
  type OnlineFormSettings, type OnlineFormAttemptDeletion, type OnlineFormDeletion,
} from './online-forms-model';
export * from './online-forms-model';

// A respondent never inherits a teacher session on a shared computer.
const respondent = createIsolatedSupabaseClient('online-form-respondent');
export const onlineFormsWorkspaceKey = (userId?: string) => ['online-forms', userId || 'anonymous'] as const;
export const onlineFormDetailKey = (userId?: string, formId?: string) => ['online-form', userId || 'anonymous', formId || 'new'] as const;
export function onlineFormError(error: unknown): string {
  const message = error instanceof Error ? error.message : error && typeof error === 'object' && 'message' in error ? String(error.message) : String(error || 'No se pudo completar la operación.');
  if (/PGRST202|Could not find the function|schema cache/i.test(message)) return 'El módulo de formularios todavía no está habilitado en esta instalación. Contacta al administrador.';
  if (/Failed to fetch|NetworkError|Load failed/i.test(message)) return 'No pudimos conectar. Comprueba tu conexión y vuelve a intentar; tus cambios locales se conservan.';
  return message;
}
async function call<T>(name: string, args: Record<string, unknown> = {}, publicCall = false): Promise<T> {
  const { data, error, status } = await (publicCall ? respondent : supabase).rpc(name, args);
  if (error) throw Object.assign(new Error(onlineFormError(error)), { code: error.code, status });
  if (data == null) throw new Error('El formulario no está disponible.');
  return data as T;
}
async function bankQuestions(user: User): Promise<BankQuestion[]> {
  return fetchAllPages<BankQuestion>((from, to) => supabase.from('v2_question_bank').select('*').eq('teacher_id', user.id).order('id').range(from, to));
}
export async function fetchOnlineFormsWorkspace(user: User): Promise<OnlineFormsWorkspace> {
  const [forms, groups, questions] = await Promise.all([
    call<OnlineForm[]>('v2_online_forms_list'),
    fetchAllPages<GroupRecord>((from, to) => supabase.from('v2_groups').select('*').eq('teacher_id', user.id).order('id').range(from, to)),
    bankQuestions(user),
  ]);
  return { forms, groups, questions: questions.filter(compatibleOnlineFormQuestion) };
}
export async function fetchOnlineFormResults(_user: User, formId: string): Promise<OnlineFormResults> {
  return call<OnlineFormResults>('v2_online_form_results', { p_form_id: formId });
}
export async function fetchOnlineFormDetail(user: User, formId: string): Promise<OnlineFormDetail> {
  const [form, results, questions] = await Promise.all([
    call<OnlineForm>('v2_online_form_detail', { p_form_id: formId }),
    call<OnlineFormResults>('v2_online_form_results', { p_form_id: formId }),
    bankQuestions(user),
  ]);
  return { form, candidates: questions.filter(compatibleOnlineFormQuestion), attempts: results.attempts, results };
}
export async function saveOnlineFormDraft(user: User, draft: OnlineFormDraft): Promise<string> {
  const questions = await bankQuestions(user);
  const form = await call<OnlineForm>('v2_online_form_save', { p_form: onlineFormDraftPayload(draft, questions) });
  return form.id;
}
export async function publishOnlineForm(_user: User, id: string): Promise<void> {
  await call('v2_online_form_set_status', { p_form_id: id, p_status: 'published' });
}
export async function closeOnlineForm(_user: User, id: string): Promise<void> {
  await call('v2_online_form_set_status', { p_form_id: id, p_status: 'closed' });
}
export async function returnOnlineFormToDraft(_user: User, id: string): Promise<OnlineForm> {
  return call<OnlineForm>('v2_online_form_set_status', { p_form_id: id, p_status: 'draft' });
}
function formRevision(form: Pick<OnlineForm, 'revision'>): number {
  if (!Number.isInteger(form.revision)) throw new Error('Actualiza el formulario antes de continuar.');
  return form.revision!;
}
export async function updateOnlineFormSettings(form: OnlineForm, settings: OnlineFormSettings): Promise<OnlineForm> {
  const payload = onlineFormSettingsPayload(settings);
  // Keep the stored instants unchanged when only another field was edited.
  const original = onlineFormSettingsFromForm(form);
  if (settings.opensAt === original.opensAt) payload.opens_at = form.opens_at;
  if (settings.closesAt === original.closesAt) payload.closes_at = form.closes_at;
  return call<OnlineForm>('v2_online_form_update_settings', { p_form_id: form.id, p_settings: payload, p_revision: formRevision(form) });
}
export async function deleteOnlineFormAttempt(form: OnlineForm, attemptId: string): Promise<OnlineFormAttemptDeletion> {
  return call<OnlineFormAttemptDeletion>('v2_online_form_delete_attempt', { p_form_id: form.id, p_attempt_id: attemptId, p_revision: formRevision(form) });
}
export async function deleteOnlineForm(form: OnlineForm, confirmation: string): Promise<OnlineFormDeletion> {
  return call<OnlineFormDeletion>('v2_online_form_delete', { p_form_id: form.id, p_revision: formRevision(form), p_confirmation: confirmation });
}
export function onlineFormStudentUrl(form: Pick<OnlineForm, 'code'>): string {
  return `${window.location.origin}/teacher#/form/${encodeURIComponent(form.code)}`;
}
export async function fetchOnlineFormMeta(code: string): Promise<OnlineFormMeta> {
  return call<OnlineFormMeta>('v2_online_form_meta', { p_code: code }, true);
}
export async function startOnlineForm(code: string, name: string, enrollment: string, token: string, group = '') {
  const args = { p_code: code, p_name: name, p_enrollment: enrollment, p_token: token };
  return normalizeOnlineFormState(await call<RawOnlineFormState>(group ? 'v2_online_form_start_grouped' : 'v2_online_form_start', group ? { ...args, p_group: group } : args, true));
}
export async function configurePublishedFormGroups(formId: string, choices: string[]) {
  return call<OnlineForm>('v2_online_form_set_group_choices', { p_form_id: formId, p_choices: choices });
}
export async function fetchOnlineFormState(token: string) {
  return normalizeOnlineFormState(await call<RawOnlineFormState>('v2_online_form_state', { p_token: token }, true));
}
export async function saveOnlineFormAnswer(token: string, itemId: string, answer: string): Promise<{ saved: boolean; submitted?: boolean; expired?: boolean; server_now?: string }> {
  return call('v2_online_form_answer', { p_token: token, p_item_id: itemId, p_answer: answer }, true);
}
export async function submitOnlineForm(token: string) {
  return normalizeOnlineFormState(await call<RawOnlineFormState>('v2_online_form_submit', { p_token: token }, true));
}
