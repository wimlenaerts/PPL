import { describe, expect, it } from 'vitest'
import { codePrefixWarning } from '../../shared/import/codes'

describe('voorvoegsel van de vraagcode', () => {
  it('geen waarschuwing als het voorvoegsel bij het vak past', () => {
    expect(codePrefixWarning('MET-012', 30, 'Meteorologie')).toBeNull()
    expect(codePrefixWarning('LAW-001', 10)).toBeNull()
  })
  it('waarschuwt bij een ander voorvoegsel', () => {
    expect(codePrefixWarning('MET-012', 40, 'Communicatie')).toBe(
      'De vraagcode MET-012 past niet bij het vak Communicatie: daar beginnen de codes met COM-.',
    )
  })
  it('geen waarschuwing zonder code, zonder streepje of bij een onbekend vak', () => {
    expect(codePrefixWarning(null, 30)).toBeNull()
    expect(codePrefixWarning('X12', 30)).toBeNull()
    expect(codePrefixWarning('MET-1', 99)).toBeNull()
  })
})
