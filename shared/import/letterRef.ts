/**
 * Antwoorden die naar een andere letter verwijzen ("B en C zijn juist",
 * "Idem als A"). Zulke vragen mogen hun antwoorden niet door elkaar zetten.
 * Geen verwijzing: "mode A en C", "klasse C en D", "luchtruim C of D",
 * "Alle andere antwoorden zijn juist".
 */
const REF =
  /(?<![A-Za-z])(?<!mode )(?<!klasse )(?<!class )(?<!luchtruim )(?<!type )[A-E]\s*(?:,\s*[A-E]\s*)*(?:en|of|&)\s*[A-E](?![A-Za-z])|\b(?:idem als|zie|antwoord) [A-E]\b/i

export function letterReference(options: string[]): string | null {
  for (const o of options) {
    const m = REF.exec(o)
    if (m) return o
  }
  return null
}
