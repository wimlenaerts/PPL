/**
 * Zet de inhoud van een Word-document om in vragen, per deel.
 *
 * Ondersteunt beide opmaken uit de voorbeeldbestanden:
 *  A: "Vraag N" als Heading 2, vraagtekst in vet, opties "a."–"e." + tab
 *  B: "Vraag N" als vette alinea, vraagtekst gewoon, opties "A."–"E." + tab
 * Antwoorden staan in tabellen (kolomparen "Vraag | Antwoord", of
 * afwisselend een rij nummers en een rij letters), per deel of achteraan.
 * Alles wordt als PLATTE TEKST bewaard.
 */
import { readDocx, type DocBlock, type DocImage, type DocParagraph, type DocTable } from './docx'

export type AnswerValue =
  | { kind: 'letter'; letter: string; confirmed: boolean }
  | { kind: 'unknown' }
  | { kind: 'open' }
  | { kind: 'missing' }

export type ItemStatus = 'actief' | 'onvolledig' | 'overgeslagen' | 'dubbel'

export interface ParsedOption {
  letter: string
  text: string
}

export interface ParsedQuestion {
  /** unieke sleutel binnen het document: "deel-vraag" */
  ref: string
  part: number
  number: number
  text: string
  options: ParsedOption[]
  answer: AnswerValue
  /** index in options van het juiste antwoord, of null */
  correctIndex: number | null
  answerConfirmed: boolean
  explanation: string | null
  /** zip-paden van afbeeldingen */
  images: string[]
  status: ItemStatus
  /** standaard mee te importeren? */
  include: boolean
  issues: string[]
  /** genormaliseerde sleutel voor dubbels (tekst + gesorteerde opties) */
  key: string
  duplicateOf: string | null
  possibleDuplicateOf: string | null
}

export interface PartReport {
  found: number
  importable: number
  withoutAnswer: number
  unconfirmed: number
  duplicates: number
  possibleDuplicates: number
  skipped: number
  images: number
}

export interface ParsedPart {
  number: number
  name: string
  order: number
  questions: ParsedQuestion[]
  report: PartReport
}

export interface RemovedSentence {
  ref: string | null
  sentence: string
  reason: string
}

export interface ParseResult {
  title: string | null
  format: 'A' | 'B' | 'gemengd' | 'onbekend'
  parts: ParsedPart[]
  images: Map<string, DocImage>
  warnings: string[]
  removedSentences: RemovedSentence[]
  totals: PartReport
}

// ---------------------------------------------------------------------
// Normalisatie en gelijkenis
// ---------------------------------------------------------------------
export function norm(s: string): string {
  return s
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

export function questionKey(text: string, options: string[]): string {
  return norm(text) + '\n' + options.map(norm).sort().join('\n')
}

function tokens(s: string): string[] {
  return norm(s).split(' ').filter(Boolean)
}

/** Dice-coëfficiënt op woorden (0..1). */
export function similarity(a: string, b: string): number {
  const ta = tokens(a)
  const tb = tokens(b)
  if (!ta.length && !tb.length) return 1
  const count = new Map<string, number>()
  for (const t of ta) count.set(t, (count.get(t) ?? 0) + 1)
  let common = 0
  for (const t of tb) {
    const c = count.get(t) ?? 0
    if (c > 0) {
      common++
      count.set(t, c - 1)
    }
  }
  return (2 * common) / (ta.length + tb.length)
}

// ---------------------------------------------------------------------
// Herkenningspatronen
// ---------------------------------------------------------------------
const RE_VRAAG = /^vraag\s+(\d{1,4})\s*[.:]?\s*$/i
const RE_OPTION = /^\s*([A-Ea-e])[.)][\t ]+(\S[\s\S]*)$/
const RE_PLACEHOLDER = /^\(?\s*(niet zichtbaar|onleesbaar|ontbreekt)\b[^)]*\)?\.?$/i
const RE_DEEL = /\bdeel\s+(\d{1,3})\b/i
const RE_ANSWER_HEADING = /^(antwoordtabel|antwoorden|overzicht juiste antwoorden|juiste antwoorden|antwoordsleutel)\b/i
const RE_NOTES_HEADING = /^(aandachtspunten|opmerkingen|toelichting)\b/i
const RE_SHARED_IMAGE = /hoort bij (?:de )?vra(?:ag|gen)\s+([\d\s,en&]+)/i
const RE_PERSONAL = /\b(je koos|koos je|hier koos|jij koos|je had|had je|fout had|jouw antwoord|je antwoord|je gaf|gaf je)\b/i
const RE_TRANSCRIPTION = /\b(foto|screenshot|tikfout(en)?|op het blad)\b|\b(staat|stond) (wel |niet )?bij [A-E]\b/i

function numbersIn(s: string): number[] {
  return (s.match(/\d+/g) ?? []).map(Number)
}

function parseAnswerCell(raw: string): AnswerValue | null {
  const v = raw.trim()
  if (!v || v === '-' || v === '–') return null
  if (v === '?') return { kind: 'unknown' }
  if (/^open/i.test(v)) return { kind: 'open' }
  const m = /^([A-Ea-e])\s*(\*)?$/.exec(v)
  if (m) return { kind: 'letter', letter: m[1].toLowerCase(), confirmed: !m[2] }
  const m2 = /^([A-Ea-e])\s*\?$/.exec(v)
  if (m2) return { kind: 'letter', letter: m2[1].toLowerCase(), confirmed: false }
  return { kind: 'unknown' }
}

/** Leest een antwoordtabel in een van beide vormen. */
export function parseAnswerTable(rows: string[][]): { answers: Map<number, AnswerValue>; problems: string[] } {
  const answers = new Map<number, AnswerValue>()
  const problems: string[] = []
  const isNum = (s: string) => /^\d{1,4}$/.test(s.trim())
  const nonEmpty = (r: string[]) => r.filter((c) => c.trim() !== '')

  const header = nonEmpty(rows[0] ?? [])
  const pairHeader = header.length >= 2 && header.every((c, i) => (i % 2 === 0 ? /^vraag$/i.test(c) : /^antwoord$/i.test(c)))

  if (pairHeader) {
    // Vorm 1: kolomparen "Vraag | Antwoord"
    for (const row of rows.slice(1)) {
      for (let c = 0; c + 1 < row.length; c += 2) {
        if (!isNum(row[c])) continue
        const val = parseAnswerCell(row[c + 1])
        if (val) answers.set(Number(row[c]), val)
      }
    }
    return { answers, problems }
  }

  // Vorm 2: afwisselend een rij nummers en een rij letters
  let i = 0
  while (i < rows.length) {
    const r = rows[i]
    const ne = nonEmpty(r)
    if (ne.length && ne.every(isNum) && i + 1 < rows.length) {
      const next = rows[i + 1]
      r.forEach((cell, c) => {
        if (!isNum(cell)) return
        const val = parseAnswerCell(next[c] ?? '')
        if (val) answers.set(Number(cell), val)
      })
      i += 2
      continue
    }
    // Vorm 3 (reserve): rijen "nummer | antwoord"
    if (r.length >= 2 && isNum(r[0])) {
      const val = parseAnswerCell(r[1])
      if (val) answers.set(Number(r[0]), val)
    } else if (ne.length) {
      problems.push(`Onbekende tabelrij genegeerd: "${ne.join(' | ').slice(0, 80)}"`)
    }
    i++
  }
  return { answers, problems }
}

// ---------------------------------------------------------------------
// Hoofdparser
// ---------------------------------------------------------------------
interface WorkQuestion {
  part: number
  number: number
  textLines: string[]
  options: ParsedOption[]
  trailing: string[]
  images: string[]
  issues: string[]
  sharedTargets: number[] | null
  headingStyle: boolean
}

interface WorkPart {
  number: number
  name: string
  order: number
  questions: WorkQuestion[]
}

export async function parseDocx(input: ArrayBuffer | Uint8Array): Promise<ParseResult> {
  const content = await readDocx(input)
  return parseBlocks(content.blocks, content.images)
}

export function parseBlocks(blocks: DocBlock[], images: Map<string, DocImage>): ParseResult {
  const warnings: string[] = []
  const removedSentences: RemovedSentence[] = []
  const parts: WorkPart[] = []
  const answerTables = new Map<number, Map<number, AnswerValue>>()
  const notes: { part: number; text: string }[] = []
  const sharedImages: { part: number; targets: number[]; image: string }[] = []

  let title: string | null = null
  let mode: 'intro' | 'questions' | 'answers' | 'notes' = 'intro'
  let current: WorkPart | null = null
  let q: WorkQuestion | null = null
  let answerPart: number | null = null
  let notesPart: number | null = null

  const ensurePart = (): WorkPart => {
    if (!current) {
      current = { number: 1, name: 'Deel 1', order: parts.length, questions: [] }
      parts.push(current)
    }
    return current
  }

  const startPart = (name: string) => {
    const m = RE_DEEL.exec(name)
    let num = m ? Number(m[1]) : parts.length + 1
    if (parts.some((p) => p.number === num)) {
      warnings.push(`Deel ${num} komt twee keer voor; tweede keer genummerd als ${parts.length + 1}.`)
      num = parts.length + 1
    }
    current = { number: num, name: name.trim().slice(0, 200), order: parts.length, questions: [] }
    parts.push(current)
    q = null
    mode = 'questions'
  }

  for (const b of blocks) {
    if (b.type === 'table') {
      handleTable(b)
      continue
    }
    const p: DocParagraph = b
    const raw = p.text.replace(/ /g, ' ')
    const text = raw.replace(/\s+/g, ' ').trim()
    const level = p.headingLevel
    const strong = level !== null || p.bold

    if (/^title$/i.test(p.styleName) || /^titel$/i.test(p.styleName)) {
      title ??= text
      continue
    }

    if (level === 1) {
      if (RE_ANSWER_HEADING.test(text) && !/^deel\b/i.test(text)) {
        mode = 'answers'
        answerPart = RE_DEEL.test(text) ? Number(RE_DEEL.exec(text)![1]) : null
        q = null
      } else if (RE_NOTES_HEADING.test(text)) {
        mode = 'notes'
        notesPart = RE_DEEL.test(text) ? Number(RE_DEEL.exec(text)![1]) : (current as WorkPart | null)?.number ?? null
        q = null
      } else if (text) {
        startPart(text)
      }
      continue
    }

    const vraag = RE_VRAAG.exec(text)
    if (vraag && strong && mode !== 'answers' && mode !== 'notes') {
      const part = ensurePart()
      mode = 'questions'
      q = {
        part: part.number,
        number: Number(vraag[1]),
        textLines: [],
        options: [],
        trailing: [],
        images: [],
        issues: [],
        sharedTargets: null,
        headingStyle: level !== null,
      }
      if (part.questions.some((x) => x.number === q!.number)) {
        warnings.push(`Deel ${part.number}: vraag ${q.number} komt meer dan eens voor; enkel de eerste wordt gebruikt.`)
        q.issues.push('Vraagnummer dubbel in dit deel')
      }
      part.questions.push(q)
      continue
    }

    if (strong && RE_ANSWER_HEADING.test(text)) {
      mode = 'answers'
      answerPart = RE_DEEL.test(text) ? Number(RE_DEEL.exec(text)![1]) : (current as WorkPart | null)?.number ?? null
      q = null
      continue
    }
    if (strong && RE_NOTES_HEADING.test(text)) {
      mode = 'notes'
      notesPart = RE_DEEL.test(text) ? Number(RE_DEEL.exec(text)![1]) : (current as WorkPart | null)?.number ?? null
      q = null
      continue
    }

    if (mode === 'answers') {
      if (p.bold && /^deel\s+\d+/i.test(text)) answerPart = Number(RE_DEEL.exec(text)![1])
      continue // legende-regels e.d. negeren
    }

    if (mode === 'notes') {
      if (text && notesPart !== null) notes.push({ part: notesPart, text })
      continue
    }

    if (mode === 'questions' && q) {
      const cq: WorkQuestion = q
      for (const img of p.images) {
        if (cq.sharedTargets) sharedImages.push({ part: cq.part, targets: cq.sharedTargets, image: img })
        else cq.images.push(img)
      }
      if (!text) continue
      const opt = RE_OPTION.exec(raw.trim())
      if (opt && (raw.includes('\t') || cq.textLines.length > 0)) {
        const letter = opt[1].toLowerCase()
        const otext = opt[2].replace(/\s+/g, ' ').trim()
        if (RE_PLACEHOLDER.test(otext)) {
          cq.issues.push(`Optie ${letter.toUpperCase()} weggelaten (“${otext}”)`)
          // positie onthouden zodat de letters blijven kloppen
          cq.options.push({ letter, text: '' })
        } else {
          cq.options.push({ letter, text: otext })
        }
        continue
      }
      const shared = RE_SHARED_IMAGE.exec(text)
      if (shared && cq.options.length === 0) {
        cq.sharedTargets = numbersIn(shared[1])
        continue
      }
      if (cq.options.length === 0) cq.textLines.push(raw.trim())
      else cq.trailing.push(text)
      continue
    }
    // inleidende tekst van een deel: negeren
  }

  function handleTable(t: DocTable) {
    const target = mode === 'answers' ? answerPart ?? (current as WorkPart | null)?.number ?? null : (current as WorkPart | null)?.number ?? null
    const { answers, problems } = parseAnswerTable(t.rows)
    if (answers.size === 0) {
      warnings.push('Een tabel zonder herkenbare antwoorden werd overgeslagen.')
      return
    }
    if (target === null) {
      warnings.push('Antwoordtabel gevonden zonder bijhorend deel; overgeslagen.')
      return
    }
    for (const pr of problems) warnings.push(`Deel ${target}: ${pr}`)
    const map = answerTables.get(target) ?? new Map<number, AnswerValue>()
    for (const [k, v] of answers) {
      if (map.has(k)) warnings.push(`Deel ${target}: antwoord voor vraag ${k} staat twee keer in de tabellen.`)
      map.set(k, v)
    }
    answerTables.set(target, map)
  }

  // -------------------------------------------------------------------
  // Afwerken: antwoorden koppelen, uitleg, afbeeldingen, status
  // -------------------------------------------------------------------
  const byRef = new Map<string, ParsedQuestion>()
  const outParts: ParsedPart[] = []
  let formatA = 0
  let formatB = 0

  for (const wp of parts) {
    const answers = answerTables.get(wp.number) ?? new Map()
    const out: ParsedQuestion[] = []
    for (const w of wp.questions) {
      if (w.headingStyle) formatA++
      else formatB++
      const ref = `${wp.number}-${w.number}`
      if (byRef.has(ref)) continue
      const issues = [...w.issues]
      const placeholderLetters = new Set(w.options.filter((o) => !o.text).map((o) => o.letter))
      const options = w.options.filter((o) => o.text)
      const seen = new Set<string>()
      for (const o of w.options) {
        if (seen.has(o.letter)) issues.push(`Optie ${o.letter.toUpperCase()} komt twee keer voor`)
        seen.add(o.letter)
      }
      const answer: AnswerValue = answers.get(w.number) ?? { kind: 'missing' }
      let correctIndex: number | null = null
      let answerConfirmed = true
      let status: ItemStatus = 'actief'

      const text = w.textLines.join('\n').trim()
      if (!text) {
        issues.push('Geen vraagtekst gevonden')
        status = 'overgeslagen'
      } else if (options.length === 0) {
        issues.push(answer.kind === 'open' ? 'Open vraag zonder antwoordopties' : 'Geen antwoordopties gevonden')
        status = 'overgeslagen'
      } else {
        if (answer.kind === 'letter') {
          answerConfirmed = answer.confirmed
          if (!answer.confirmed) issues.push('Antwoord niet bevestigd door de school (*)')
          const idx = options.findIndex((o) => o.letter === answer.letter)
          if (idx >= 0) correctIndex = idx
          else if (placeholderLetters.has(answer.letter)) issues.push(`Juist antwoord ${answer.letter.toUpperCase()} is een weggelaten optie`)
          else issues.push(`Juist antwoord ${answer.letter.toUpperCase()} bestaat niet bij deze vraag`)
        } else if (answer.kind === 'unknown') {
          issues.push('Antwoord niet bekend (?)')
        } else if (answer.kind === 'open') {
          issues.push('In de tabel aangeduid als open vraag')
        } else {
          issues.push('Geen antwoord gevonden in de antwoordtabel')
        }
        if (options.length < 2) issues.push(`Slechts ${options.length} antwoordoptie (minstens 2 nodig)`)
        if (options.length > 5) issues.push('Meer dan 5 antwoordopties')
        if (correctIndex === null || options.length < 2 || options.length > 5) status = 'onvolledig'
      }

      const pq: ParsedQuestion = {
        ref,
        part: wp.number,
        number: w.number,
        text,
        options,
        answer,
        correctIndex,
        answerConfirmed,
        explanation: null,
        images: [...w.images],
        status,
        // standaard enkel vragen met een antwoord; de beheerder kan andere aanvinken
        include: status === 'actief',
        issues,
        key: questionKey(text, options.map((o) => o.text)),
        duplicateOf: null,
        possibleDuplicateOf: null,
      }
      if (w.trailing.length) pq.explanation = w.trailing.join('\n')
      byRef.set(ref, pq)
      out.push(pq)
    }
    // antwoorden zonder vraag melden
    for (const n of answers.keys()) {
      if (!wp.questions.some((w) => w.number === n)) warnings.push(`Deel ${wp.number}: antwoordtabel bevat vraag ${n}, maar die vraag werd niet gevonden.`)
    }
    outParts.push({ number: wp.number, name: wp.name, order: wp.order, questions: out, report: emptyReport() })
  }
  for (const n of answerTables.keys()) {
    if (!parts.some((p) => p.number === n)) warnings.push(`Antwoordtabel voor deel ${n}, maar dat deel bestaat niet.`)
  }

  // Gedeelde afbeeldingen ("De weerkaart hieronder hoort bij vraag 48, 49 en 50")
  for (const s of sharedImages) {
    for (const n of s.targets) {
      const pq = byRef.get(`${s.part}-${n}`)
      if (pq && !pq.images.includes(s.image)) pq.images.push(s.image)
      else if (!pq) warnings.push(`Afbeelding verwijst naar vraag ${n} van deel ${s.part}, die niet bestaat.`)
    }
  }

  // Aandachtspunten -> uitleg
  for (const n of notes) attachNote(n.part, n.text)

  function attachNote(part: number, text: string) {
    const m = /^vra(?:ag|gen)\s+\d+(?:\s*(?:,|en|&)\s*(?:vraag\s+)?\d+)*/i.exec(text)
    if (!m) {
      warnings.push(`Deel ${part}: algemene opmerking niet aan een vraag gekoppeld: “${text.slice(0, 90)}${text.length > 90 ? '…' : ''}”`)
      return
    }
    const nums = numbersIn(m[0])
    const rest = text.slice(m[0].length)
    const colon = rest.indexOf(':')
    if (colon === -1 || colon > 200) {
      warnings.push(`Deel ${part}: verwijzing zonder uitleg niet gebruikt: “${text.slice(0, 90)}${text.length > 90 ? '…' : ''}”`)
      return
    }
    const body = rest.slice(colon + 1).trim()
    const sentences = body.split(/(?<=[.!?])\s+(?=[A-Z“"'(À-Ý0-9])/)
    const kept: string[] = []
    for (const s of sentences) {
      const refText = `${part}-${nums.join('/')}`
      if (RE_PERSONAL.test(s)) {
        removedSentences.push({ ref: refText, sentence: s, reason: 'persoonlijke opmerking' })
        continue
      }
      if (RE_TRANSCRIPTION.test(s)) {
        removedSentences.push({ ref: refText, sentence: s, reason: 'opmerking over de bron (foto/tikfout)' })
        continue
      }
      kept.push(s)
    }
    if (!kept.length) return
    for (const num of nums) {
      const pq = byRef.get(`${part}-${num}`)
      if (!pq) {
        warnings.push(`Deel ${part}: aandachtspunt voor vraag ${num}, maar die vraag bestaat niet.`)
        continue
      }
      if (pq.status === 'overgeslagen') continue
      let localized = kept
        .map((s) => replaceLetterRefs(s, pq, nums))
        .filter((s): s is string => s !== null)
        .join(' ')
        .trim()
      if (!localized) continue
      localized = localized.charAt(0).toUpperCase() + localized.slice(1)
      pq.explanation = pq.explanation ? `${localized}\n\n${pq.explanation}` : localized
    }
  }

  /** "antwoord C" -> "antwoord “<tekst van C>”", want opties worden geschud. */
  function replaceLetterRefs(sentence: string, pq: ParsedQuestion, nums: number[]): string | null {
    const mentions = [...sentence.matchAll(/\bvraag\s+(\d+)\b/gi)].map((x) => Number(x[1])).filter((n) => nums.includes(n))
    if (mentions.length && !mentions.includes(pq.number)) return null // zin gaat over een andere vraag
    const canResolve = mentions.includes(pq.number) || nums.length === 1
    return sentence.replace(/\b([Aa]ntwoord(?:en)?)\s+([A-Ea-e])\b/g, (all, word: string, letter: string) => {
      if (!canResolve) {
        if (!pq.issues.includes('Uitleg verwijst naar een antwoordletter; nakijken')) pq.issues.push('Uitleg verwijst naar een antwoordletter; nakijken')
        return all
      }
      const o = pq.options.find((x) => x.letter === letter.toLowerCase())
      return o ? `${word} “${o.text}”` : all
    })
  }

  // Dubbels binnen het bestand
  const all = outParts.flatMap((p) => p.questions).filter((x) => x.status !== 'overgeslagen')
  const firstByKey = new Map<string, ParsedQuestion>()
  for (const pq of all) {
    const first = firstByKey.get(pq.key)
    if (!first) {
      firstByKey.set(pq.key, pq)
      continue
    }
    pq.duplicateOf = first.ref
    pq.status = 'dubbel'
    pq.include = false
    const a = first.correctIndex !== null ? norm(first.options[first.correctIndex].text) : null
    const b = pq.correctIndex !== null ? norm(pq.options[pq.correctIndex].text) : null
    if (a && b && a !== b) {
      pq.issues.push(`Dubbel van ${labelRef(first.ref)}, maar met een ANDER juist antwoord`)
      first.issues.push(`Dubbel ${labelRef(pq.ref)} heeft een ander juist antwoord`)
    } else {
      pq.issues.push(`Dubbel van ${labelRef(first.ref)}`)
      // ontbrekende informatie overnemen naar de eerste
      if (first.correctIndex === null && pq.correctIndex !== null) {
        first.correctIndex = first.options.findIndex((o) => norm(o.text) === b)
        if (first.correctIndex < 0) first.correctIndex = null
        else {
          first.answerConfirmed = pq.answerConfirmed
          first.status = first.options.length >= 2 ? 'actief' : 'onvolledig'
          first.issues.push(`Antwoord overgenomen van dubbel ${labelRef(pq.ref)}`)
        }
      }
      if (pq.explanation && !first.explanation?.includes(pq.explanation)) {
        first.explanation = first.explanation ? `${first.explanation}\n\n${pq.explanation}` : pq.explanation
      }
      for (const img of pq.images) if (!first.images.includes(img)) first.images.push(img)
    }
  }
  // Mogelijke dubbels (bijna gelijk)
  const uniques = all.filter((x) => x.status !== 'dubbel')
  for (let i = 0; i < uniques.length; i++) {
    for (let j = 0; j < i; j++) {
      const a = uniques[j]
      const b = uniques[i]
      if (b.possibleDuplicateOf) break
      const optsA = a.options.map((o) => norm(o.text)).sort().join('\n')
      const optsB = b.options.map((o) => norm(o.text)).sort().join('\n')
      const sameOpts = optsA === optsB
      const textSim = similarity(a.text, b.text)
      const optSim = similarity(optsA, optsB)
      // zelfde opties maar een ander juist antwoord = een andere vraag
      const ansA = a.correctIndex !== null ? norm(a.options[a.correctIndex].text) : null
      const ansB = b.correctIndex !== null ? norm(b.options[b.correctIndex].text) : null
      const answersDiffer = ansA !== null && ansB !== null && similarity(ansA, ansB) < 0.8
      if (answersDiffer) continue
      if ((sameOpts && textSim >= 0.5) || (textSim >= 0.8 && optSim >= 0.9)) {
        b.possibleDuplicateOf = a.ref
        b.include = false
        b.issues.push(`Lijkt op ${labelRef(a.ref)} (mogelijke dubbel; standaard niet geïmporteerd)`)
      }
    }
  }

  // Rapport per deel
  const totals = emptyReport()
  for (const p of outParts) {
    const r = p.report
    for (const pq of p.questions) {
      r.found++
      if (pq.status === 'overgeslagen') r.skipped++
      else if (pq.status === 'dubbel') r.duplicates++
      else {
        if (pq.possibleDuplicateOf) r.possibleDuplicates++
        if (pq.status === 'onvolledig') r.withoutAnswer++
        if (pq.include) r.importable++
        if (pq.correctIndex !== null && !pq.answerConfirmed) r.unconfirmed++
      }
      r.images += pq.images.length
    }
    for (const k of Object.keys(totals) as (keyof PartReport)[]) totals[k] += r[k]
  }

  const format = formatA && formatB ? 'gemengd' : formatA ? 'A' : formatB ? 'B' : 'onbekend'
  return { title, format, parts: outParts, images, warnings, removedSentences, totals }
}

function emptyReport(): PartReport {
  return { found: 0, importable: 0, withoutAnswer: 0, unconfirmed: 0, duplicates: 0, possibleDuplicates: 0, skipped: 0, images: 0 }
}

export function labelRef(ref: string): string {
  const [p, n] = ref.split('-')
  return `deel ${p} vraag ${n}`
}
