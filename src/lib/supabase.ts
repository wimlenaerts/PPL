import { createClient } from '@supabase/supabase-js'

const url = import.meta.env.VITE_SUPABASE_URL
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY

if (!url || !anonKey) {
  // Bewust geen fallback: zonder configuratie werkt er niets.
  console.error('VITE_SUPABASE_URL en VITE_SUPABASE_ANON_KEY ontbreken.')
}

/**
 * De frontend gebruikt UITSLUITEND de publieke anon-sleutel. Alle toegang
 * wordt in de database bewaakt met RLS en database-functies.
 */
export const supabase = createClient(url ?? 'http://localhost', anonKey ?? 'missing', {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
    flowType: 'implicit', // uitnodigingslinks van de beheerder komen via de admin-API
  },
})

export const QUESTION_IMAGE_BUCKET = 'question-images'
export const IMPORT_BUCKET = 'imports'
