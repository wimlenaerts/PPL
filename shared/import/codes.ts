/** Vraagcodes: voorvoegsel per vak. Klein bestand, ook bruikbaar in de browser. */

/** Gebruikelijk voorvoegsel van de vraagcode per vak (code van het vak). */
export const CODE_PREFIX: Record<number, string> = {
  10: 'LAW', 20: 'HPL', 30: 'MET', 40: 'COM', 50: 'POF', 60: 'OPS', 70: 'FPP', 80: 'AGK', 90: 'NAV',
}

/** Waarschuwing als het voorvoegsel van een code (deel vóór "-") niet bij het vak past. */
export function codePrefixWarning(code: string | null | undefined, subjectCode: number | null | undefined, subjectName?: string): string | null {
  if (!code || subjectCode == null) return null
  const expected = CODE_PREFIX[subjectCode]
  const dash = code.indexOf('-')
  if (!expected || dash < 1) return null
  const prefix = code.slice(0, dash)
  if (prefix === expected) return null
  return `De vraagcode ${code} past niet bij het vak ${subjectName ?? subjectCode}: daar beginnen de codes met ${expected}-.`
}
