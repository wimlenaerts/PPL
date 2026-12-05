import { NavLink, Navigate, Route, Routes } from 'react-router-dom'
import { PageHeader } from '../../components/ui'
import AdminUsers from './AdminUsers'
import AdminImport from './AdminImport'

const TABS = [
  { to: 'importeren', label: 'Importeren' },
  { to: 'gebruikers', label: 'Gebruikers' },
]

export default function Admin() {
  return (
    <div>
      <PageHeader title="Beheer" />
      <nav className="seg mb-4" aria-label="Beheer">
        {TABS.map((t) => (
          <NavLink key={t.to} to={t.to} className={({ isActive }) => `rounded-md px-3 py-1.5 text-sm ${isActive ? 'bg-white font-semibold shadow-sm dark:bg-slate-950' : ''}`}>
            {t.label}
          </NavLink>
        ))}
      </nav>
      <Routes>
        <Route index element={<Navigate to="gebruikers" replace />} />
        <Route path="gebruikers" element={<AdminUsers />} />
        <Route path="importeren" element={<AdminImport />} />
      </Routes>
    </div>
  )
}
