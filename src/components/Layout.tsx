import { useState } from 'react'
import { NavLink, Outlet } from 'react-router-dom'
import { useAuth } from '../lib/auth'

const NAV = [
  { to: '/', label: 'Dashboard', end: true },
  { to: '/leerpad', label: 'Leerpad' },
  { to: '/test', label: 'Test' },
  { to: '/flashcards', label: 'Flashcards' },
  { to: '/rapporten', label: 'Rapporten' },
  { to: '/vragen', label: 'Vragen' },
  { to: '/instellingen', label: 'Instellingen' },
]

function linkCls({ isActive }: { isActive: boolean }) {
  return `block rounded-lg px-3 py-2 text-sm ${
    isActive
      ? 'bg-sky-100 font-semibold text-sky-900 dark:bg-sky-900/40 dark:text-sky-100'
      : 'text-slate-700 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
  }`
}

export default function Layout() {
  const { profile, signOut } = useAuth()
  const [open, setOpen] = useState(false)
  const items = profile?.role === 'admin' ? [...NAV, { to: '/beheer', label: 'Beheer' }] : NAV

  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/90 backdrop-blur dark:border-slate-800 dark:bg-slate-950/90">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-2">
          <div className="flex items-center gap-2">
            <button className="btn btn-sm md:hidden" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label="Menu">
              ☰
            </button>
            <span className="font-semibold tracking-tight">PPL-oefentool</span>
          </div>
          <nav className="hidden gap-1 md:flex" aria-label="Hoofdmenu">
            {items.map((n) => (
              <NavLink key={n.to} to={n.to} end={'end' in n ? n.end : false} className={linkCls}>
                {n.label}
              </NavLink>
            ))}
          </nav>
          <div className="flex items-center gap-2">
            <span className="hidden text-xs muted lg:inline">{profile?.display_name || profile?.email}</span>
            <button className="btn btn-sm" onClick={signOut}>
              Afmelden
            </button>
          </div>
        </div>
        {open && (
          <nav className="border-t border-slate-200 px-4 py-2 md:hidden dark:border-slate-800" aria-label="Hoofdmenu">
            {items.map((n) => (
              <NavLink key={n.to} to={n.to} end={'end' in n ? n.end : false} className={linkCls} onClick={() => setOpen(false)}>
                {n.label}
              </NavLink>
            ))}
          </nav>
        )}
      </header>
      <main className="mx-auto max-w-6xl px-4 py-5">
        <Outlet />
      </main>
    </div>
  )
}
