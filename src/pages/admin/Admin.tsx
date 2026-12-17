import { NavLink, Navigate, Route, Routes } from 'react-router-dom'
import { PageHeader } from '../../components/ui'
import AdminUsers from './AdminUsers'
import AdminImport from './AdminImport'
import AdminSubjects from './AdminSubjects'
import AdminQuestions from './AdminQuestions'
import AdminReports from './AdminReports'
import AdminDuplicates from './AdminDuplicates'

const TABS = [
  { to: 'vragen', label: 'Vragen' },
  { to: 'importeren', label: 'Importeren' },
  { to: 'dubbels', label: 'Dubbels' },
  { to: 'meldingen', label: 'Meldingen' },
  { to: 'vakken', label: 'Vakken' },
  { to: 'gebruikers', label: 'Gebruikers' },
]

export default function Admin() {
  return (
    <div>
      <PageHeader title="Beheer" />
      <nav className="seg mb-4 flex-wrap" aria-label="Beheer">
        {TABS.map((t) => (
          <NavLink key={t.to} to={`/beheer/${t.to}`} className={({ isActive }) => `rounded-md px-3 py-1.5 text-sm ${isActive ? 'bg-white font-semibold shadow-sm dark:bg-slate-950' : ''}`}>
            {t.label}
          </NavLink>
        ))}
      </nav>
      <Routes>
        <Route index element={<Navigate to="vragen" replace />} />
        <Route path="vragen" element={<AdminQuestions />} />
        <Route path="importeren" element={<AdminImport />} />
        <Route path="dubbels" element={<AdminDuplicates />} />
        <Route path="meldingen" element={<AdminReports />} />
        <Route path="vakken" element={<AdminSubjects />} />
        <Route path="gebruikers" element={<AdminUsers />} />
      </Routes>
    </div>
  )
}
