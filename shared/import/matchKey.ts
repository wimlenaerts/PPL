/**
 * Vingerafdruk "match_sleutel": herkent een vraag aan haar inhoud, ook in
 * Excel-bestanden die buiten de app gemaakt zijn. Dezelfde berekening staat
 * in de database (public._match_key) en in het hulpscript dat de
 * Excel-bestanden aanmaakt.
 *
 *  1. Normaliseer elke tekst: Unicode NFKD, alle niet-ASCII-tekens weg,
 *     kleine letters, spaties vooraan en achteraan weg, een voorvoegsel
 *     zoals "(nr.123)" weg, daarna alles weg behalve a–z en 0–9.
 *  2. Normaliseer de vraag en alle ingevulde antwoorden; sorteer de
 *     antwoorden alfabetisch.
 *  3. Plak vraag en antwoorden aan elkaar met "|" ertussen.
 *  4. SHA-256, hexadecimaal, de eerste 16 tekens.
 */

const PREFIX = /^\(?nr\.?\s*\d+\)?/

export function matchNorm(s: string | null | undefined): string {
  const ascii = (s ?? '').normalize('NFKD').replace(/[^\x00-\x7f]/g, '')
  return ascii.toLowerCase().trim().replace(PREFIX, '').replace(/[^a-z0-9]/g, '')
}

/** De tekst waarvan de vingerafdruk genomen wordt (handig om te testen). */
export function matchSource(question: string, options: (string | null | undefined)[]): string {
  const opts = options.filter((o): o is string => !!o && o.trim() !== '').map(matchNorm)
  opts.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  return [matchNorm(question), ...opts].join('|')
}

export async function matchKey(question: string, options: (string | null | undefined)[]): Promise<string> {
  const bytes = new TextEncoder().encode(matchSource(question, options))
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 16)
}

export const MATCH_KEY_RE = /^[0-9a-f]{16}$/
