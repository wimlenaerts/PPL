/**
 * Kant-en-klare prompt voor een AI-dienst (Claude, ChatGPT of een andere),
 * en de link die de prompt meteen invult. Geen naam, e-mailadres of andere
 * persoonsgegevens in de prompt.
 */

export type AiApp = 'claude' | 'claude_app' | 'chatgpt' | 'andere'
export type AiKind = 'eenvoudiger' | 'dieper' | 'praktijk' | 'oefenvragen'

export const AI_KINDS: { value: AiKind; label: string; text: string }[] = [
  { value: 'eenvoudiger', label: 'Eenvoudiger uitleggen', text: 'Leg het eenvoudiger uit, stap voor stap, alsof ik er nog niets van weet.' },
  { value: 'dieper', label: 'Dieper ingaan', text: 'Ga dieper in op de achterliggende theorie en de regels.' },
  { value: 'praktijk', label: 'Voorbeeld uit de praktijk', text: 'Geef een concreet voorbeeld uit de praktijk van een privépiloot in België.' },
  { value: 'oefenvragen', label: 'Drie gelijkaardige oefenvragen', text: 'Maak drie gelijkaardige oefenvragen met vier antwoordmogelijkheden. Zet de oplossingen met uitleg pas onderaan.' },
]

export const AI_APPS: Record<AiApp, { label: string; base: string; param: string | null }> = {
  claude: { label: 'Claude', base: 'https://claude.ai/new', param: 'q' },
  // officieel: de desktopapp opent een nieuw gesprek met ingevulde prompt (tot ca. 14 000 tekens)
  claude_app: { label: 'Claude-app', base: 'claude://claude.ai/new', param: 'q' },
  chatgpt: { label: 'ChatGPT', base: 'https://chatgpt.com/', param: 'q' },
  andere: { label: 'andere AI-app', base: '', param: null },
}

/** Langer dan dit en de link wordt onbetrouwbaar: dan kopiëren en de site openen. */
export const MAX_URL = 7000

const LETTERS = ['A', 'B', 'C', 'D', 'E']

export interface PromptInput {
  subject: string | null
  topic: string | null
  question: string
  /** in de volgorde op het scherm */
  options: { id: string; text: string }[]
  correctId: string | null
  chosenId: string | null
  extra: string | null
  explanation?: string | null
  hasImage: boolean
  kind: AiKind
}

export function buildPrompt(p: PromptInput): string {
  const opts = p.options.map((o, i) => `${LETTERS[i]}. ${o.text}`).join('\n')
  const txt = (id: string | null) => {
    const i = p.options.findIndex((o) => o.id === id)
    return i < 0 ? 'geen antwoord' : `${LETTERS[i]}. ${p.options[i].text}`
  }
  const kind = AI_KINDS.find((k) => k.value === p.kind)?.text ?? ''
  const known = [p.explanation, p.extra].filter((x): x is string => !!x && x.trim() !== '').join('\n\n')
  const lines = [
    'Je bent instructeur voor het theorie-examen PPL(A) (Private Pilot Licence Aeroplane, vergunning van privépiloot voor vliegtuigen) in België. Antwoord in eenvoudig Nederlands en leg elke afkorting uit.',
    '',
    `Vak: ${p.subject ?? '?'} – thema: ${p.topic ?? '?'}`,
    `Vraag: ${p.question}`,
    'Antwoorden:',
    opts,
    `Juist volgens mijn vragenbank: ${txt(p.correctId)}`,
    `Mijn antwoord: ${txt(p.chosenId)}`,
    `Uitleg die ik al heb: ${known || '(geen)'}`,
  ]
  if (p.hasImage) lines.push('', 'Bij deze vraag hoort een figuur. Die voeg ik zelf toe aan dit gesprek.')
  lines.push(
    '',
    kind,
    'Leg voor elk fout antwoord uit waarom het fout is.',
    'Werk visueel als dat de uitleg echt duidelijker maakt, bijvoorbeeld bij techniek, het menselijk lichaam, meteorologie, navigatie of vliegprestaties: maak dan een schema, tabel of eenvoudige tekening. Beslis zelf of dat nuttig is; bij een vraag die puur over tekst of regels gaat, is het niet nodig.',
    'Geef alleen een ezelsbrug als er in de luchtvaart een algemeen bekende bestaat (zoals "From high to low, look out below" bij de hoogtemeter). Verzin er zelf geen.',
    'Klopt het antwoord uit mijn vragenbank volgens jou niet met de officiële regels (EASA, European Union Aviation Safety Agency, het Europese luchtvaartagentschap; of ICAO, International Civil Aviation Organization, de internationale burgerluchtvaartorganisatie), zeg dat dan duidelijk en noem de bron.',
  )
  return lines.join('\n')
}

/** Link die de prompt meteen invult, of null als dat niet kan (te lang, andere app). */
export function promptUrl(app: AiApp, prompt: string): string | null {
  const a = AI_APPS[app]
  if (!a.param) return null
  const url = `${a.base}?${a.param}=${encodeURIComponent(prompt)}`
  return url.length <= MAX_URL ? url : null
}

/** Adres om te openen als de prompt niet in de link past. */
export function siteUrl(app: AiApp, custom: string | null): string | null {
  if (app === 'andere') return custom && /^https:\/\//.test(custom) ? custom : null
  return AI_APPS[app].base
}

export const AI_APP_CHOICES: { value: AiApp; label: string; hint: string }[] = [
  { value: 'claude_app', label: 'Claude-app op de computer', hint: 'Opent de Claude-desktopapp met de vraag al ingevuld.' },
  { value: 'claude', label: 'Claude (website of telefoon)', hint: 'Opent claude.ai; op een telefoon met de Claude-app opent meestal de app.' },
  { value: 'chatgpt', label: 'ChatGPT', hint: 'Opent chatgpt.com met de vraag al ingevuld; op een telefoon met de app opent meestal de app.' },
  { value: 'andere', label: 'Een andere AI-app', hint: 'De vraag wordt gekopieerd en het adres dat je opgeeft wordt geopend. Plak de vraag daar.' },
]
