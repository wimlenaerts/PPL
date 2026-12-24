import { lazy, Suspense } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
import { needsPassword, useAuth } from './lib/auth'
import Layout from './components/Layout'
import { Spinner } from './components/ui'
import Login from './pages/Login'
import SetPassword from './pages/SetPassword'

// Pagina's worden pas geladen na aanmelden.
const Dashboard = lazy(() => import('./pages/Dashboard'))
const TestSetup = lazy(() => import('./pages/TestSetup'))
const TestRun = lazy(() => import('./pages/TestRun'))
const Flashcards = lazy(() => import('./pages/Flashcards'))
const FlashcardRun = lazy(() => import('./pages/FlashcardRun'))
const Reports = lazy(() => import('./pages/Reports'))
const Questions = lazy(() => import('./pages/Questions'))
const Settings = lazy(() => import('./pages/Settings'))
const Learn = lazy(() => import('./pages/Learn'))
const LearnRoute = lazy(() => import('./pages/Learn').then((m) => ({ default: m.LearnRoute })))
const LessonRun = lazy(() => import('./pages/LessonRun'))
const Admin = lazy(() => import('./pages/admin/Admin'))

export default function App() {
  const { loading, session, profile, recovery, signOut } = useAuth()

  if (loading) return <div className="p-6"><Spinner /></div>

  if (!session) {
    return (
      <Routes>
        <Route path="/wachtwoord-instellen" element={<SetPassword />} />
        <Route path="*" element={<Login />} />
      </Routes>
    )
  }

  if (needsPassword(session, recovery)) return <SetPassword />

  if (!profile) return <div className="p-6"><Spinner label="Profiel laden…" /></div>

  if (!profile.active) {
    return (
      <div className="flex min-h-screen items-center justify-center px-4">
        <div className="card max-w-sm space-y-3">
          <p>Je account is gedeactiveerd. Neem contact op met de beheerder.</p>
          <button className="btn" onClick={signOut}>Afmelden</button>
        </div>
      </div>
    )
  }

  return (
    <Suspense fallback={<div className="p-6"><Spinner /></div>}>
      <Routes>
        <Route element={<Layout />}>
          <Route index element={<Dashboard />} />
          <Route path="leerpad" element={<Learn />} />
          <Route path="leerpad/les/:lessonId" element={<LessonRun />} />
          <Route path="leerpad/:subjectId" element={<LearnRoute />} />
          <Route path="test" element={<TestSetup />} />
          <Route path="test/:id" element={<TestRun />} />
          <Route path="flashcards" element={<Flashcards />} />
          <Route path="flashcards/:id" element={<FlashcardRun />} />
          <Route path="rapporten" element={<Reports />} />
          <Route path="vragen" element={<Questions />} />
          <Route path="instellingen" element={<Settings />} />
          {profile.role === 'admin' && <Route path="beheer/*" element={<Admin />} />}
          <Route path="wachtwoord-instellen" element={<Navigate to="/" replace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </Suspense>
  )
}
