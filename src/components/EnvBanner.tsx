/**
 * Balk bovenaan elke testversie (Netlify Deploy Preview of branch deploy).
 * Toont met welke Supabase-database de browser praat, zodat je nooit per
 * ongeluk in de echte database test. Op de echte site wordt niets getoond.
 */

// Projectcode van de echte database (geen geheim: staat in elk webadres).
const PROD_REF = 'wxlxfwykomtsseymrtjs'

export default function EnvBanner() {
  const context = __NETLIFY_CONTEXT__
  if (!context || context === 'production') return null
  let ref = '?'
  try {
    ref = new URL(import.meta.env.VITE_SUPABASE_URL).hostname.split('.')[0]
  } catch {
    /* geen geldige URL */
  }
  const prod = ref === PROD_REF
  return (
    <div
      role="status"
      className={`px-4 py-1.5 text-center text-sm font-semibold ${
        prod ? 'bg-red-700 text-white' : 'bg-amber-300 text-amber-950'
      }`}
    >
      {prod
        ? `⚠ TESTVERSIE MET DE ECHTE DATABASE (${ref}) – niets uitproberen`
        : `Testversie – testdatabase (${ref})`}
    </div>
  )
}
