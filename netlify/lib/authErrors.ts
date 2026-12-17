import { HttpError } from './server'

/** Maakt van een foutmelding van Supabase Auth een uitleg in gewoon Nederlands (met de originele tekst erbij). */
export function inviteError(message: string, code?: string): HttpError {
  const m = `${code ?? ''} ${message}`
  if (/already|registered|exists/i.test(m)) return new HttpError(409, 'Dit e-mailadres heeft al een account.')
  if (/not.?authori[sz]ed/i.test(m)) {
    return new HttpError(400,
      `Supabase weigert naar dit adres te mailen ("${message}"). De ingebouwde e-maildienst van Supabase mailt alleen naar leden van je Supabase-team. ` +
      'Koppel een eigen SMTP-dienst (Supabase › Authentication › Emails › SMTP Settings), of gebruik intussen "Link kopiëren".')
  }
  if (/rate.?limit|too many|429/i.test(m)) {
    return new HttpError(429,
      `Te veel e-mails verstuurd ("${message}"). De ingebouwde e-maildienst van Supabase verstuurt maar 2 mails per uur. ` +
      'Koppel een eigen SMTP-dienst, wacht een uur, of gebruik intussen "Link kopiëren".')
  }
  return new HttpError(400, `Uitnodigen mislukt: ${message}`)
}
