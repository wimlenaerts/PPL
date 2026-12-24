/**
 * Vak en zip-bestand afleiden uit de bestandsnamen bij een upload.
 * <vak>.xlsx hoort bij <vak>-afbeeldingen.zip; de beheerder kan het verbeteren.
 */

/** Bekende namen per vakcode (genormaliseerd: kleine letters, enkel a-z en 0-9). */
const ALIASES: Record<number, string[]> = {
  10: ['airlaw', 'law', 'luchtvaartwetgeving', 'luchtrecht', 'wetgeving'],
  20: ['humanperformance', 'hpl', 'humanperformanceandlimitations', 'menselijkeprestaties'],
  30: ['meteorologie', 'meteo', 'met', 'meteorology'],
  40: ['communicatie', 'com', 'communications', 'radiotelefonie'],
  50: ['vliegprincipes', 'principlesofflight', 'pof'],
  60: ['operationeleprocedures', 'operationalprocedures', 'ops'],
  70: ['vluchtprestatiesenplanning', 'vluchtprestaties', 'flightperformanceandplanning', 'fpp'],
  80: ['algemenevliegtuigkennis', 'aircraftgeneralknowledge', 'agk'],
  90: ['navigatie', 'navigation', 'nav'],
}

const norm = (s: string) => s.normalize('NFKD').replace(/[^\x00-\x7f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '')

/** Naam zonder extensie, zonder "-afbeeldingen", "_upload_2026-12-24" en datums. */
export function fileStem(fileName: string): string {
  let s = fileName.split(/[\\/]/).pop() ?? fileName
  s = s.replace(/\.[a-z0-9]+$/i, '')
  s = s.replace(/[-_ ]?afbeeldingen$/i, '')
  s = s.replace(/[-_ ]?upload.*$/i, '')
  s = s.replace(/[-_ ]?\d{4}-\d{2}-\d{2}.*$/, '')
  s = s.replace(/[-_ ]?(oefenvragen|vragen)?[-_ ]?(jan|feb|mrt|maa|apr|mei|jun|jul|aug|sep|okt|nov|dec)[a-z]*[-_ ]?\d{4}$/i, '')
  s = s.replace(/[-_ ]?oefenvragen$/i, '')
  return s
}

export interface SubjectLite { id: string; code: number; name: string }

/** Vak bij een bestandsnaam, of null als het niet zeker is. */
export function guessSubject(fileName: string, subjects: SubjectLite[]): SubjectLite | null {
  const stem = norm(fileStem(fileName))
  if (!stem) return null
  for (const s of subjects) {
    const names = [norm(s.name), norm(s.name.replace(/\(.*\)/, '')), ...(ALIASES[s.code] ?? [])]
    if (names.includes(stem)) return s
  }
  return null
}

/** Zip-bestand dat bij een Excel-bestand hoort (zelfde naam + "-afbeeldingen"). */
export function pairZip(xlsxName: string, zipNames: string[]): string | null {
  const stem = norm(fileStem(xlsxName))
  return zipNames.find((z) => norm(fileStem(z)) === stem) ?? null
}
