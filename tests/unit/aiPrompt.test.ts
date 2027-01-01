import { describe, expect, it } from 'vitest'
import { buildPrompt, promptUrl, siteUrl } from '../../src/lib/aiPrompt'

const base = {
  subject: 'Meteorologie', topic: 'Druksystemen', question: 'Wat verwacht je niet in een anti-cyclone?',
  options: [{ id: 'a', text: 'Mist' }, { id: 'b', text: 'Inversie' }, { id: 'c', text: 'Wijdverspreide sterke wind & regen' }],
  correctId: 'c', chosenId: 'a', extra: 'Let op: hoge druk geeft weinig wind.', hasImage: false, kind: 'eenvoudiger' as const,
}

describe('AI-prompt', () => {
  it('bevat vak, thema, vraag, antwoorden zoals op het scherm, juist en mijn antwoord', () => {
    const p = buildPrompt(base)
    expect(p).toContain('Vak: Meteorologie – thema: Druksystemen')
    expect(p).toContain('A. Mist\nB. Inversie\nC. Wijdverspreide sterke wind & regen')
    expect(p).toContain('Juist volgens mijn vragenbank: C. Wijdverspreide sterke wind & regen')
    expect(p).toContain('Mijn antwoord: A. Mist')
    expect(p).toContain('kleurrijke tekening')
    expect(p).toContain('waarom het fout is')
    expect(p).toContain('algemeen bekend')
    expect(p).toContain('Bouw je les zo op:')
    expect(p).toContain('Mijn wens: ')
    expect(p).toContain('EASA')
    expect(p).not.toMatch(/@|e-mail/i)
  })
  it('meldt een figuur', () => {
    expect(buildPrompt({ ...base, hasImage: true })).toContain('figuur')
  })
  it('link met correct gecodeerde prompt', () => {
    const p = buildPrompt(base)
    const u = promptUrl('chatgpt', p)!
    expect(u.startsWith('https://chatgpt.com/?q=')).toBe(true)
    expect(decodeURIComponent(u.split('?q=')[1])).toBe(p)
    expect(promptUrl('claude_app', p)!.startsWith('claude://claude.ai/new?q=')).toBe(true)
    expect(promptUrl('claude', p)!.startsWith('https://claude.ai/new?q=')).toBe(true)
  })
  it('te lange prompt of andere app: geen link, wel de site openen', () => {
    expect(promptUrl('claude', 'x'.repeat(13000))).toBeNull()
    expect(promptUrl('claude_app', 'x'.repeat(13000))).not.toBeNull()
    expect(promptUrl('andere', 'kort')).toBeNull()
    expect(siteUrl('andere', 'https://gemini.google.com')).toBe('https://gemini.google.com')
    expect(siteUrl('andere', 'javascript:alert(1)')).toBeNull()
  })
})
