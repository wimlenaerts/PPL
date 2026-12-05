/**
 * Parsertests op de drie voorbeeldbestanden in voorbeelden/.
 * Die bestanden staan bewust NIET in git (ze bevatten de vragen); zijn ze
 * er niet, dan worden deze tests overgeslagen en draaien enkel de tests
 * op zelfgemaakte documenten (tests/unit/parser-synthetic.test.ts).
 */
import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { parseDocx, type ParseResult, type ParsedQuestion } from '../../shared/import/parseQuestions'

const FILES = {
  com: 'voorbeelden/Communicatie_oefenvragen_Nov2026.docx',
  hp: 'voorbeelden/Human_Performance_oefenvragen_Nov2026.docx',
  met: 'voorbeelden/Meteorologie_oefenvragen_Nov2026.docx',
}
const available = Object.values(FILES).every((f) => existsSync(f))

function q(r: ParseResult, part: number, num: number): ParsedQuestion {
  const x = r.parts.find((p) => p.number === part)?.questions.find((y) => y.number === num)
  if (!x) throw new Error(`vraag ${part}-${num} niet gevonden`)
  return x
}
const correctText = (x: ParsedQuestion) => (x.correctIndex === null ? null : x.options[x.correctIndex].text)

describe.skipIf(!available)('voorbeeldbestanden', () => {
  it('Human Performance (opmaak A, tabel met afwisselende rijen achteraan)', async () => {
    const r = await parseDocx(readFileSync(FILES.hp))
    expect(r.format).toBe('A')
    expect(r.parts.map((p) => [p.number, p.questions.length])).toEqual([[1, 35], [2, 51]])
    expect(r.totals.importable).toBe(86)
    expect(r.totals.withoutAnswer).toBe(0)
    // nummering herbegint per deel
    expect(q(r, 1, 1).text).toBe('In de longslagader stroomt bloed van:')
    expect(correctText(q(r, 1, 1))).toBe('Het hart naar de longen en bevat zuurstofarm bloed') // d
    expect(q(r, 2, 1).text).toBe('De meeste luchtvaartongevallen worden veroorzaakt door...')
    expect(correctText(q(r, 2, 1))).toBe('menselijke fouten.') // c
    expect(correctText(q(r, 2, 51))).toMatch(/^De attitude van een piloot heeft een cruciale invloed/) // a
    // placeholders "(niet zichtbaar op screenshot)" weggelaten -> 2 opties
    expect(q(r, 2, 43).options.map((o) => o.text)).toEqual(['Punt A', 'Punt B'])
    expect(correctText(q(r, 2, 43))).toBe('Punt B')
    // vergelijkbare maar verschillende vragen zijn GEEN dubbel
    expect(q(r, 2, 25).possibleDuplicateOf).toBeNull()
  })

  it('Meteorologie (opmaak A, *, ?, afbeeldingen, dubbels)', async () => {
    const r = await parseDocx(readFileSync(FILES.met))
    expect(r.format).toBe('A')
    expect(r.parts.map((p) => [p.number, p.questions.length])).toEqual([[1, 24], [2, 50], [3, 18]])
    // afbeeldingen: 3 in het bestand, gekoppeld aan 1-2, 1-15 en (gedeeld) 2-48/49/50
    expect(r.images.size).toBe(3)
    expect(q(r, 1, 2).images).toHaveLength(1)
    expect(q(r, 1, 15).images).toHaveLength(1)
    const map = q(r, 2, 48).images[0]
    expect(q(r, 2, 49).images).toEqual([map])
    expect(q(r, 2, 50).images).toEqual([map])
    expect(q(r, 2, 48).text).toBe('De wind in plaats H is')
    // * = niet bevestigd, ? = onvolledig
    expect(q(r, 1, 21).answerConfirmed).toBe(false)
    expect(q(r, 1, 21).status).toBe('onvolledig') // slechts 1 optie
    expect(q(r, 1, 24).answer).toEqual({ kind: 'unknown' })
    expect(q(r, 1, 24).status).toBe('onvolledig')
    expect(q(r, 1, 24).correctIndex).toBeNull()
    // dubbels: 14 van de 18 vragen uit deel 3 staan ook in deel 2
    expect(r.parts[2].report.duplicates).toBe(14)
    expect(q(r, 3, 4).duplicateOf).toBe('2-41')
    expect(q(r, 3, 4).include).toBe(false)
    expect(q(r, 3, 17).status).toBe('actief')
    expect(r.totals.importable).toBe(74) // vragen met ? (nog geen antwoord) gaan niet standaard mee
  })

  it('Communicatie (opmaak B, kolomparen per deel, aandachtspunten)', async () => {
    const r = await parseDocx(readFileSync(FILES.com))
    expect(r.format).toBe('B')
    expect(r.parts.map((p) => [p.number, p.questions.length])).toEqual([[1, 22], [2, 50], [3, 32]])
    expect(correctText(q(r, 1, 1))).toBe('Black Mountain Radio') // D
    expect(correctText(q(r, 2, 50))).toMatch(/^Door de verkeersleiding worden gewijzigd/) // C
    expect(correctText(q(r, 3, 32))).toBe('Light – moderate – severe') // D
    // open vraag wordt overgeslagen
    expect(q(r, 3, 29).status).toBe('overgeslagen')
    expect(q(r, 3, 29).issues.join()).toMatch(/Open vraag/)
    // weggelaten placeholder D bij 2-6, juist antwoord C blijft
    expect(q(r, 2, 6).options).toHaveLength(3)
    expect(correctText(q(r, 2, 6))).toBe('7600')
    // aandachtspunten -> uitleg, zonder persoonlijke zinnen
    expect(q(r, 3, 8).explanation).toMatch(/^“ROGER” betekent enkel/)
    expect(q(r, 3, 8).explanation).not.toMatch(/koos je/)
    expect(q(r, 2, 2).explanation).not.toMatch(/je koos|fout had/)
    expect(r.removedSentences.some((s) => /Hier koos je D/.test(s.sentence))).toBe(true)
    // één aandachtspunt voor twee vragen
    expect(q(r, 1, 3).explanation).toMatch(/correction/)
    expect(q(r, 1, 16).explanation).toMatch(/correction/)
    // antwoordletter vervangen door de tekst (opties worden geschud)
    expect(q(r, 1, 19).explanation).toMatch(/antwoord “Er is bezorgdheid/)
    expect(q(r, 1, 4).explanation).not.toMatch(/vraag 19/)
    // dubbels: exact (3-24 = 1-21) en mogelijk (3-9 ~ 1-3, 2-39 ~ 2-8)
    expect(q(r, 3, 24).duplicateOf).toBe('1-21')
    expect(q(r, 3, 9).possibleDuplicateOf).toBe('1-3')
    expect(q(r, 2, 39).possibleDuplicateOf).toBe('2-8')
    expect(q(r, 2, 21).possibleDuplicateOf).toBeNull() // WILCO-vragen zijn verschillend
  })

  it('opties: twee tot vijf, letters hoofdletterongevoelig', async () => {
    for (const f of Object.values(FILES)) {
      const r = await parseDocx(readFileSync(f))
      for (const p of r.parts) {
        for (const x of p.questions) {
          if (x.status === 'actief') {
            expect(x.options.length).toBeGreaterThanOrEqual(2)
            expect(x.options.length).toBeLessThanOrEqual(5)
            expect(x.correctIndex).not.toBeNull()
          }
        }
      }
    }
  })
})
