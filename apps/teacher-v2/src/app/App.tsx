import { lazy, Suspense, type ReactElement } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { AppShell } from './AppShell';
import { useAuth } from '../features/auth/AuthProvider';
import { AuthCallbackPage } from '../features/auth/AuthCallbackPage';
import { LegalConsentGate } from '../features/auth/LegalConsentGate';
import { LoginPage } from '../features/auth/LoginPage';
import { OnboardingExperience } from '../features/onboarding/OnboardingExperience';
import { LoadingScreen } from '../shared/components';
import {
  loadAgendaPage,
  loadEnarm2027Page,
  loadAnalyticsPage,
  loadAttendancePage,
  loadBankPage,
  loadClassroomPage,
  loadMandibleGamePage,
  loadDashboardPage,
  loadPreparePage,
  loadEvaluationWorkspacePage,
  loadExamsPage,
  loadExamPrintPage,
  loadGradebookPage,
  loadGroupDetailPage,
  loadGroupsPage,
  loadOmrPage,
  loadOmrSheetsPage,
  loadPeriodsPage,
  loadPilotHealthPage,
  loadReportsPage,
  loadSettingsPage,
  loadStudent360Page,
  loadSupportPage,
} from './route-loaders';

const DashboardPage = lazy(() => loadDashboardPage().then((module) => ({ default: module.DashboardPage })));
const Enarm2027Page = lazy(() => loadEnarm2027Page().then((module) => ({ default: module.Enarm2027Page })));
const EvaluationWorkspacePage = lazy(() => loadEvaluationWorkspacePage().then(module => ({ default: module.EvaluationWorkspacePage })));
const PreparePage = lazy(() => loadPreparePage().then((module) => ({ default: module.PreparePage })));
const AgendaPage = lazy(() => loadAgendaPage().then((module) => ({ default: module.AgendaPage })));
const GroupsPage = lazy(() => loadGroupsPage().then((module) => ({ default: module.GroupsPage })));
const GroupDetailPage = lazy(() => loadGroupDetailPage().then((module) => ({ default: module.GroupDetailPage })));
const AttendancePage = lazy(() => loadAttendancePage().then((module) => ({ default: module.AttendancePage })));
const ClassroomPage = lazy(() => loadClassroomPage().then((module) => ({ default: module.ClassroomPage })));
const MandibleGamePage = lazy(loadMandibleGamePage);
const BankPage = lazy(() => loadBankPage().then((module) => ({ default: module.BankPage })));
const ExamPrintPage = lazy(() => loadExamPrintPage().then((module) => ({ default: module.ExamPrintPage })));
const ExamsPage = lazy(() => loadExamsPage().then((module) => ({ default: module.ExamsPage })));
const OmrPage = lazy(() => loadOmrPage().then((module) => ({ default: module.OmrPage })));
const OmrSheetsPage = lazy(() => loadOmrSheetsPage().then((module) => ({ default: module.OmrSheetsPage })));
const GradebookPage = lazy(() => loadGradebookPage().then((module) => ({ default: module.GradebookPage })));
const Student360Page = lazy(() => loadStudent360Page().then((module) => ({ default: module.Student360Page })));
const PeriodsPage = lazy(() => loadPeriodsPage().then((module) => ({ default: module.PeriodsPage })));
const ReportsPage = lazy(() => loadReportsPage().then((module) => ({ default: module.ReportsPage })));
const AnalyticsPage = lazy(() => loadAnalyticsPage().then((module) => ({ default: module.AnalyticsPage })));
const SettingsPage = lazy(() => loadSettingsPage().then((module) => ({ default: module.SettingsPage })));
const SupportPage = lazy(() => loadSupportPage().then((module) => ({ default: module.SupportPage })));
const PilotHealthPage = lazy(() => loadPilotHealthPage().then((module) => ({ default: module.PilotHealthPage })));

const AttendanceJustificationsPage = lazy(() => import('../features/attendance/AttendanceJustificationsPage').then(module => ({ default: module.AttendanceJustificationsPage })));
const JointAttendancePage = lazy(() => import('../features/attendance/JointAttendancePage').then(module => ({ default: module.JointAttendancePage })));
const AttendanceJoinPage = lazy(() => import('../features/attendance/AttendanceJoinPage').then(module => ({ default: module.AttendanceJoinPage })));
const OnlineFormsPage = lazy(() => import('../features/forms/OnlineFormsPage').then(module => ({ default: module.OnlineFormsPage })));
const RespondFormPage = lazy(() => import('../features/forms/RespondFormPage').then(module => ({ default: module.RespondFormPage })));
const CrosswordPage = lazy(() => import('../features/forms/CrosswordPage').then(module => ({ default: module.CrosswordPage })));
const RespondCrosswordPage = lazy(() => import('../features/forms/CrosswordPage').then(module => ({ default: module.RespondCrosswordPage })));

function ProtectedShell() {
  const auth = useAuth();
  const location = useLocation();
  if (auth.status === 'loading') return <LoadingScreen />;
  if (auth.status !== 'authenticated') return <Navigate to="/login" state={{ returnTo: location.pathname }} replace />;
  return (
    <LegalConsentGate>
      <OnboardingExperience>
        <AppShell />
      </OnboardingExperience>
    </LegalConsentGate>
  );
}

function tool(element: ReactElement, label: string): ReactElement {
  return <Suspense fallback={<LoadingScreen label={label} />}>{element}</Suspense>;
}

export function App() {
  const physicalPath = window.location.pathname.replace(/\/+$/, '') || '/';
  if (physicalPath === '/auth/confirm') return <AuthCallbackPage kind="confirmation" />;
  if (physicalPath === '/auth/recovery') return <AuthCallbackPage kind="recovery" />;

  return (
    <Routes>
      <Route path="/form/:code" element={tool(<RespondFormPage />, 'Abriendo formulario…')} />
      <Route path="/crossword/:code" element={tool(<RespondCrosswordPage />, 'Abriendo crucigrama…')} />
      <Route path="/attendance-join" element={tool(<AttendanceJoinPage />, 'Abriendo registro de asistencia…')} />
      <Route path="/login" element={<LoginPage />} />
      <Route element={<ProtectedShell />}>
        <Route index element={tool(<DashboardPage />, 'Preparando tu centro docente…')} />
        <Route path="evaluate" element={tool(<EvaluationWorkspacePage />, 'Abriendo Evaluar…')} />
        <Route path="prepare" element={tool(<PreparePage />, 'Abriendo preguntas y exámenes…')} />
        <Route path="games/mandibula" element={tool(<MandibleGamePage />, 'Preparando el juego de mandíbula…')} />
        <Route path="enarm-2027" element={tool(<Enarm2027Page />, 'Preparando tu estudio ENARM 2027…')} />
        <Route path="agenda" element={tool(<AgendaPage />, 'Abriendo Agenda…')} />
        <Route path="attendance-justifications" element={tool(<AttendanceJustificationsPage />, 'Consultando justificaciones…')} />
        <Route path="groups" element={tool(<GroupsPage />, 'Abriendo Grupos…')} />
        <Route path="groups/:groupId" element={tool(<GroupDetailPage />, 'Abriendo el grupo…')} />
        <Route path="attendance-joint" element={tool(<JointAttendancePage />, 'Abriendo asistencia conjunta…')} />
        <Route path="attendance-joint/:eventId" element={tool(<JointAttendancePage />, 'Abriendo asistencia conjunta…')} />
        <Route path="attendance" element={tool(<AttendancePage />, 'Abriendo Asistencia…')} />
        <Route path="attendance/:groupId" element={tool(<AttendancePage />, 'Abriendo Asistencia…')} />
        <Route path="classroom" element={tool(<ClassroomPage />, 'Preparando Modo Clase…')} />
        <Route path="classroom/:sessionId" element={tool(<ClassroomPage />, 'Abriendo la sesión…')} />
        <Route path="classroom/:sessionId/health" element={tool(<PilotHealthPage />, 'Calculando salud del piloto…')} />
        <Route path="bank" element={tool(<BankPage />, 'Abriendo banco de preguntas…')} />
        <Route path="forms" element={tool(<OnlineFormsPage />, 'Abriendo formularios…')} />
        <Route path="forms/new" element={tool(<OnlineFormsPage create />, 'Preparando formulario…')} />
        <Route path="forms/:formId" element={tool(<OnlineFormsPage />, 'Abriendo formulario…')} />
        <Route path="crosswords" element={tool(<CrosswordPage />, 'Abriendo crucigramas…')} />
        <Route path="exams" element={tool(<ExamsPage />, 'Abriendo Evaluaciones…')} />
        <Route path="exams/new" element={tool(<ExamsPage create />, 'Preparando la evaluación…')} />
        <Route path="exams/:examId/print" element={tool(<ExamPrintPage />, 'Preparando cuadernillo…')} />
        <Route path="exams/:examId" element={tool(<ExamsPage />, 'Abriendo la evaluación…')} />
        <Route path="omr" element={tool(<OmrPage />, 'Abriendo OMR…')} />
        <Route path="omr/:examId" element={tool(<OmrPage />, 'Abriendo OMR…')} />
        <Route path="omr/:examId/sheets" element={tool(<OmrSheetsPage />, 'Preparando hojas OMR…')} />
        <Route path="gradebook" element={tool(<GradebookPage />, 'Abriendo Calificaciones…')} />
        <Route path="gradebook/:groupId" element={tool(<GradebookPage />, 'Abriendo el Libro…')} />
        <Route path="students" element={tool(<Student360Page />, 'Abriendo perfil del alumno…')} />
        <Route path="students/:groupId/:studentId" element={tool(<Student360Page />, 'Abriendo el expediente…')} />
        <Route path="periods" element={tool(<PeriodsPage />, 'Abriendo Periodos…')} />
        <Route path="periods/:groupId" element={tool(<PeriodsPage />, 'Abriendo Periodos…')} />
        <Route path="reports" element={tool(<ReportsPage />, 'Abriendo Reportes…')} />
        <Route path="reports/:groupId" element={tool(<ReportsPage />, 'Preparando el reporte…')} />
        <Route path="analytics" element={tool(<AnalyticsPage />, 'Calculando analítica…')} />
        <Route path="analytics/:groupId" element={tool(<AnalyticsPage />, 'Analizando el grupo…')} />
        <Route path="settings" element={tool(<SettingsPage />, 'Abriendo Configuración…')} />
        <Route path="support" element={tool(<SupportPage />, 'Abriendo Soporte…')} />
      </Route>
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}
