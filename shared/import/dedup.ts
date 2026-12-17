/**
 * Wanneer zijn twee vragen "dezelfde vraag"?
 *
 * Binnen hetzelfde vak, als de genormaliseerde vraagtekst gelijk is EN de
 * genormaliseerde antwoordmogelijkheden als verzameling gelijk zijn (de
 * volgorde telt niet). Normaliseren = accenten weg, kleine letters, enkel
 * letters a-z en cijfers, één spatie ertussen. Bij de vraagtekst valt ook
 * een nummer vooraan weg, zoals "(nr.123)" of "201 ".
 *
 * Dezelfde regel staat in de database (public._fp_norm / _fingerprint in
 * migratie 0007). tests/db/dedup.test.ts controleert dat beide gelijk zijn.
 */

/** Normaliseert een tekst (antwoordmogelijkheid of uitleg). */
export function fpNorm(s: string | null | undefined): string {
  return (s ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

const NUMBER_PREFIX = /^(?:(?:nr|nummer|vraag) ?)?[0-9]+ /

/** Normaliseert een vraagtekst: zoals fpNorm, zonder nummer vooraan. */
export function fpQuestionNorm(s: string | null | undefined): string {
  return fpNorm(s).replace(NUMBER_PREFIX, '')
}

/** Leesbare sleutel (de database bewaart er de SHA-256 van). */
export function fingerprintSource(text: string, options: string[]): string {
  const opts = options.map(fpNorm).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  return [fpQuestionNorm(text), ...opts].join('\n')
}

// ---------------------------------------------------------------------
// Dubbels zoeken in een lijst vragen (Beheer › Dubbels zoeken)
// ---------------------------------------------------------------------
export interface DupQuestion {
  id: string
  subject_id: string
  text: string
  options: string[]
  /** index in options, of null */
  correct_index: number | null
  answer_confirmed: boolean
  explanation: string | null
  images: number
  status: string
  created_at: string
  /** aantal keer beantwoord door gebruikers (alleen informatief) */
  usage?: number
}

export interface DupGroup {
  subject_id: string
  /** 'dubbel' = zelfde vraag en antwoorden (en geen tegenstrijdig juist antwoord);
   *  'bijna' = zelfde vraagtekst, licht andere antwoorden of ander juist antwoord */
  kind: 'dubbel' | 'bijna'
  /** voorgestelde vraag die blijft (eerste in questions) */
  keep: string
  questions: DupQuestion[]
  reason: string
}

const correctText = (q: DupQuestion) => (q.correct_index === null ? null : fpNorm(q.options[q.correct_index]))

/** Hoe meer informatie, hoe hoger. Bij gelijkstand wint de oudste. */
function infoScore(q: DupQuestion): number {
  return (q.correct_index !== null ? 8 : 0) + (q.answer_confirmed && q.correct_index !== null ? 4 : 0) +
    (q.explanation ? 2 : 0) + (q.images > 0 ? 1 : 0)
}

export function sortForKeep(qs: DupQuestion[]): DupQuestion[] {
  return [...qs].sort((a, b) => infoScore(b) - infoScore(a) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
}

function overlap(a: DupQuestion, b: DupQuestion): number {
  const A = new Set(a.options.map(fpNorm))
  const B = new Set(b.options.map(fpNorm))
  const inter = [...A].filter((x) => B.has(x)).length
  return inter / Math.max(1, new Set([...A, ...B]).size)
}

/**
 * Zoekt echte dubbels en bijna-dubbels. Vragen met dezelfde tekst maar
 * duidelijk andere antwoorden (minder dan de helft gemeenschappelijk)
 * zijn aparte vragen en worden niet gemeld.
 */
export function findDuplicates(questions: DupQuestion[]): DupGroup[] {
  const groups: DupGroup[] = []
  const byText = new Map<string, DupQuestion[]>()
  for (const q of questions) {
    const k = q.subject_id + '\u0000' + fpQuestionNorm(q.text)
    byText.set(k, [...(byText.get(k) ?? []), q])
  }
  for (const list of byText.values()) {
    if (list.length < 2) continue
    // 1. echte dubbels: zelfde vingerafdruk
    const byFp = new Map<string, DupQuestion[]>()
    for (const q of list) {
      const k = fingerprintSource(q.text, q.options)
      byFp.set(k, [...(byFp.get(k) ?? []), q])
    }
    const inExact = new Set<string>()
    for (const same of byFp.values()) {
      if (same.length < 2) continue
      const answers = new Set(same.map(correctText).filter((x) => x !== null))
      const sorted = sortForKeep(same)
      if (answers.size <= 1) {
        groups.push({ subject_id: same[0].subject_id, kind: 'dubbel', keep: sorted[0].id, questions: sorted, reason: 'Zelfde vraag en antwoordmogelijkheden.' })
        same.forEach((q) => inExact.add(q.id))
      } else {
        groups.push({ subject_id: same[0].subject_id, kind: 'bijna', keep: sorted[0].id, questions: sorted, reason: 'Zelfde vraag en antwoorden, maar een ander juist antwoord.' })
        same.forEach((q) => inExact.add(q.id))
      }
    }
    // 2. bijna-dubbels: zelfde tekst, antwoorden overlappen grotendeels
    const rest = list.filter((q) => !inExact.has(q.id))
    const reps = [...byFp.values()].filter((s) => s.length >= 2).map((s) => s[0])
    const pool = [...rest, ...reps]
    const seen = new Set<string>()
    for (const a of rest) {
      if (seen.has(a.id)) continue
      const near = pool.filter((b) => b.id !== a.id && !seen.has(b.id) && overlap(a, b) >= 0.5)
      if (!near.length) continue
      const members = [a, ...near]
      members.forEach((q) => seen.add(q.id))
      const sorted = sortForKeep(members)
      groups.push({ subject_id: a.subject_id, kind: 'bijna', keep: sorted[0].id, questions: sorted, reason: 'Zelfde vraagtekst, licht andere antwoordmogelijkheden.' })
    }
  }
  return groups.sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'dubbel' ? -1 : 1))
}
