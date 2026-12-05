import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQuery } from '@tanstack/react-query'
import { supabase } from '../lib/supabase'
import { rpc } from '../lib/api'
import { useSections, useSubjects } from '../lib/queries'
import { startAttempt } from '../lib/start'
import { Empty, ErrorBox, PageHeader, PlainText, Seg, Spinner } from '../components/ui'
import QuestionImages from '../components/QuestionImages'
import QuestionTools from '../components/QuestionTools'

type List = '' | 'fout' | 'moeilijk' | 'gemarkeerd' | 'notities'
const PAGE = 25
const LETTERS = ['A', 'B', 'C', 'D', 'E']

interface Item {
  id: string; text: string; answer_confirmed: boolean; subject_id: string; subject_code: number
  section_name: string | null; has_image: boolean; flagged: boolean; has_note: boolean
  times_correct: number; times_wrong: number
}
interface Detail { correct_option_id: string | null; explanation: string | null }

function QuestionDetail({ item }: { item: Item }) {
  const [shown, setShown] = useState(false)
  const content = useQuery({
    queryKey: ['question-content', item.id],
    queryFn: async () => {
      const [o, i] = await Promise.all([
        supabase.from('question_options').select('id, text').eq('question_id', item.id).order('position'),
        supabase.from('question_images').select('storage_path').eq('question_id', item.id).order('sort_order'),
      ])
      if (o.error) throw o.error
      if (i.error) throw i.error
      return { options: o.data as { id: string; text: string }[], images: (i.data ?? []).map((x) => x.storage_path as string) }
    },
  })
  const detail = useQuery({
    queryKey: ['question-detail', item.id],
    queryFn: () => rpc<Detail>('get_question_detail', { p_question: item.id }),
    enabled: shown,
  })
  if (content.isLoading) return <Spinner />
  if (content.error) return <ErrorBox error={content.error} />
  const d = shown ? detail.data : undefined
  return (
    <div className="space-y-3 border-t border-slate-100 pt-3 dark:border-slate-800">
      <QuestionImages paths={content.data!.images} />
      <ul className="space-y-1 text-sm">
        {content.data!.options.map((o, j) => {
          const correct = d && o.id === d.correct_option_id
          return (
            <li key={o.id} className={`flex gap-2 rounded-md px-2 py-1 ${correct ? 'bg-emerald-50 font-medium text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200' : ''}`}>
              <span className="font-mono">{LETTERS[j]}</span><PlainText text={o.text} />
              {correct && <span className="ml-auto whitespace-nowrap text-xs">✓ juist</span>}
            </li>
          )
        })}
      </ul>
      {!shown ? (
        <button className="btn btn-sm" onClick={() => setShown(true)}>Antwoord tonen</button>
      ) : detail.isLoading ? <Spinner /> : detail.error ? <ErrorBox error={detail.error} /> : (
        <>
          {!d?.correct_option_id && <p className="text-sm muted">Voor deze vraag is nog geen juist antwoord ingevuld.</p>}
          {!item.answer_confirmed && <p className="text-xs muted">Let op: dit antwoord is niet bevestigd in de bron.</p>}
          {d?.explanation && <p className="rounded-md bg-slate-50 p-2 text-sm dark:bg-slate-800/60"><span className="font-medium">Uitleg: </span><PlainText text={d.explanation} /></p>}
        </>
      )}
      <QuestionTools questionId={item.id} />
    </div>
  )
}

export default function Questions() {
  const nav = useNavigate()
  const subjects = useSubjects()
  const [subjectId, setSubjectId] = useState('')
  const [sectionId, setSectionId] = useState('')
  const [list, setList] = useState<List>('')
  const [input, setInput] = useState('')
  const [q, setQ] = useState('')
  const [page, setPage] = useState(0)
  const [open, setOpen] = useState<string | null>(null)
  const [startError, setStartError] = useState<unknown>(null)
  const sections = useSections(subjectId || null)

  // pas zoeken na een korte pauze in het typen
  useEffect(() => {
    const t = setTimeout(() => { setQ(input.trim()); setPage(0) }, 300)
    return () => clearTimeout(t)
  }, [input])

  const result = useQuery({
    queryKey: ['mylist', 'search', subjectId, sectionId, list, q, page],
    queryFn: () => rpc<{ total: number; items: Item[] }>('search_questions', {
      p: { subject_id: subjectId || null, section_id: sectionId || null, list: list || null, q, offset: page * PAGE, limit: PAGE },
    }),
    placeholderData: (prev) => prev,
  })
  const total = result.data?.total ?? 0
  const pages = Math.max(1, Math.ceil(total / PAGE))
  const set = (f: () => void) => { f(); setPage(0); setOpen(null) }

  async function practice() {
    setStartError(null)
    try {
      const id = await startAttempt({
        kind: 'test', mode: 'oefen', subject_id: subjectId || null, section_ids: sectionId ? [sectionId] : [],
        selection: list && list !== 'notities' ? list : 'alle', count: Math.min(total, 50),
      })
      nav(`/test/${id}`)
    } catch (e) {
      setStartError(e)
    }
  }

  return (
    <div className="space-y-4">
      <PageHeader title="Vragenbank" />
      <section className="card space-y-3">
        <div className="grid gap-3 sm:grid-cols-3">
          <div>
            <label className="label" htmlFor="v-vak">Vak</label>
            <select id="v-vak" className="input" value={subjectId} onChange={(e) => set(() => { setSubjectId(e.target.value); setSectionId('') })}>
              <option value="">Alle vakken</option>
              {subjects.data?.map((s) => <option key={s.id} value={s.id}>{s.code} {s.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="v-deel">Onderdeel</label>
            <select id="v-deel" className="input" value={sectionId} disabled={!subjectId || !sections.data?.length} onChange={(e) => set(() => setSectionId(e.target.value))}>
              <option value="">Alle onderdelen</option>
              {sections.data?.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </div>
          <div>
            <label className="label" htmlFor="v-zoek">Zoeken</label>
            <input id="v-zoek" className="input" type="search" maxLength={200} placeholder="Woord in vraag of antwoord" value={input} onChange={(e) => setInput(e.target.value)} />
          </div>
        </div>
        <Seg<List>
          label="Lijst"
          value={list}
          onChange={(v) => set(() => setList(v))}
          options={[
            { value: '', label: 'Alle' }, { value: 'fout', label: 'Fout' }, { value: 'moeilijk', label: 'Moeilijk' },
            { value: 'gemarkeerd', label: 'Gemarkeerd' }, { value: 'notities', label: 'Met notitie' },
          ]}
        />
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
          <span className="muted">{result.isLoading ? 'zoeken…' : `${total} ${total === 1 ? 'vraag' : 'vragen'}`}</span>
          {total > 0 && !q && list !== 'notities' && (
            <button className="btn btn-sm btn-primary" onClick={practice}>Oefen deze selectie{total > 50 ? ' (50 willekeurig)' : ''}</button>
          )}
        </div>
        <ErrorBox error={startError ?? result.error} />
      </section>

      {result.isLoading ? <Spinner /> : !result.data?.items.length ? <Empty>Geen vragen gevonden.</Empty> : (
        <ul className="space-y-2">
          {result.data.items.map((it) => (
            <li key={it.id} className="card">
              <button className="flex w-full items-start gap-3 text-left" onClick={() => setOpen(open === it.id ? null : it.id)} aria-expanded={open === it.id}>
                <div className="min-w-0 flex-1">
                  <PlainText text={it.text} className={open === it.id ? '' : 'line-clamp-2'} />
                  <div className="mt-1 flex flex-wrap gap-x-2 text-xs muted">
                    <span>vak {it.subject_code}</span>
                    {it.section_name && <span>· {it.section_name}</span>}
                    {it.times_correct + it.times_wrong > 0 && <span>· {it.times_correct}/{it.times_correct + it.times_wrong} juist</span>}
                    {it.has_image && <span>· afbeelding</span>}
                    {it.flagged && <span>· ★ gemarkeerd</span>}
                    {it.has_note && <span>· ✎ notitie</span>}
                  </div>
                </div>
                <span className="muted" aria-hidden>{open === it.id ? '▴' : '▾'}</span>
              </button>
              {open === it.id && <div className="mt-3"><QuestionDetail item={it} /></div>}
            </li>
          ))}
        </ul>
      )}
      {pages > 1 && (
        <div className="flex items-center justify-between text-sm">
          <button className="btn btn-sm" disabled={page === 0} onClick={() => { setPage(page - 1); setOpen(null) }}>← Vorige</button>
          <span className="muted">Pagina {page + 1} van {pages}</span>
          <button className="btn btn-sm" disabled={page + 1 >= pages} onClick={() => { setPage(page + 1); setOpen(null) }}>Volgende →</button>
        </div>
      )}
    </div>
  )
}
