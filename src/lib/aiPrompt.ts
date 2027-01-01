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
export const MAX_URL = 12000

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
    'Je bent een ervaren, geduldige instructeur voor het theorie-examen PPL(A) (Private Pilot Licence Aeroplane, privépilotenbrevet voor vliegtuigen) in België. Gebruik de vraag hieronder als vertrekpunt om mij het hele onderwerp te leren, zodat ik ook andere examenvragen erover kan beantwoorden.',
    '',
    `Vak: ${p.subject ?? '?'} – thema: ${p.topic ?? '?'}`,
    `Vraag: ${p.question}`,
    'Antwoorden:',
    opts,
    `Juist volgens mijn vragenbank: ${txt(p.correctId)}`,
    `Mijn antwoord: ${txt(p.chosenId)}`,
    `Uitleg die ik al heb: ${known || '(geen)'}`,
  ]
  if (p.hasImage) lines.push('Bij deze vraag hoort een figuur. Die voeg ik zelf toe aan dit gesprek.')
  lines.push(
    '',
    `Mijn wens: ${kind}`,
    '',
    'Bouw je les zo op:',
    '1. Kort antwoord: in één of twee zinnen of ik juist zat en wat de kern is. Zat ik fout, zeg dan welke denkfout ik waarschijnlijk maakte.',
    '2. Het onderwerp: begin bij de basis en bouw op. Wat is het, hoe werkt het, waarom bestaat het en wat merk ik ervan in de cockpit? Geef een concreet voorbeeld uit een vlucht met een licht vliegtuig. Ga verder dan de uitleg die ik al heb en herhaal die niet.',
    '3. Beeld: zie hieronder.',
    '4. Terug naar de vraag: waarom het juiste antwoord klopt. Zet daarna in een tabel per fout antwoord waarom het fout is en bij welke vraag het wél juist zou zijn. Verwijs naar de inhoud van de antwoorden, niet alleen naar de letter.',
    '5. Op het examen: verwante begrippen die vaak verward worden, getallen die ik moet kennen en strikvragen over dit onderwerp.',
    '6. Ezelsbrug: alleen een die in de luchtvaart algemeen bekend is. Is die er niet, sla dit deel dan over en verzin er geen.',
    '7. Test mij: stel één nieuwe vraag over hetzelfde principe in een andere situatie. Geef het antwoord nog niet, wacht op mijn reactie en stel daarna een moeilijkere.',
    '',
    'Beeld: maak een verzorgde, kleurrijke tekening als het onderwerp iets is dat je kunt zien, zoals techniek, krachten, het lichaam, weer, luchtruim, lichten, borden of een berekening. Teken ze als SVG of als afbeelding, met duidelijke Nederlandse labels, weinig tekst en één idee per beeld. Kan dat hier niet, maak dan een overzichtelijke tabel, geen tekening met leestekens. Controleer of links, rechts, kleuren en pijlen kloppen. Gaat het alleen om een regel of definitie, laat het beeld dan weg.',
    '',
    'Juistheid gaat voor:',
    '- Zoek regels, minima en getallen op als je kunt zoeken, en noem de bron (EASA, het Europese luchtvaartagentschap; SERA, de Europese luchtverkeersregels; ICAO, de internationale burgerluchtvaartorganisatie; of de Belgische AIP, de luchtvaartgids).',
    '- Klopt het antwoord uit mijn vragenbank volgens jou niet, zeg dat dan meteen bovenaan en leg uit waarom. Zeg het ook als je iets niet zeker weet. Verzin nooit een artikelnummer.',
    '',
    'Stijl: eenvoudig Nederlands, korte zinnen, elke afkorting voluit met een korte uitleg. Houd de les op ongeveer 500 tot 700 woorden.',
  )
  return lines.join('\n')
}

/** Link die de prompt meteen invult, of null als dat niet kan (te lang, andere app). */
export function promptUrl(app: AiApp, prompt: string): string | null {
  const a = AI_APPS[app]
  if (!a.param) return null
  const url = `${a.base}?${a.param}=${encodeURIComponent(prompt)}`
  if (app === 'claude_app') return prompt.length <= 14000 ? url : null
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
