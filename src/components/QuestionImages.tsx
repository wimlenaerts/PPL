import { useEffect, useState } from 'react'
import { signedImageUrls } from '../lib/api'

/** Afbeeldingen uit de privébucket, via tijdelijk ondertekende links. */
export default function QuestionImages({ paths }: { paths: string[] }) {
  const [urls, setUrls] = useState<Record<string, string>>({})
  const [zoom, setZoom] = useState<string | null>(null)
  const key = paths.join('|')
  useEffect(() => {
    let alive = true
    if (paths.length) signedImageUrls(paths).then((u) => alive && setUrls(u)).catch(() => {})
    return () => { alive = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key])
  if (!paths.length) return null
  return (
    <>
      <div className="flex flex-wrap gap-2">
        {paths.map((p) =>
          urls[p] ? (
            <button key={p} type="button" onClick={() => setZoom(urls[p])} className="block" aria-label="Afbeelding vergroten">
              <img src={urls[p]} alt="Afbeelding bij de vraag" className="max-h-72 max-w-full rounded-lg border border-slate-200 bg-white object-contain dark:border-slate-700" />
            </button>
          ) : (
            <div key={p} className="h-32 w-48 animate-pulse rounded-lg bg-slate-200 dark:bg-slate-800" />
          ),
        )}
      </div>
      {zoom && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={() => setZoom(null)} role="dialog" aria-label="Afbeelding">
          <img src={zoom} alt="Afbeelding bij de vraag (vergroot)" className="max-h-full max-w-full rounded bg-white object-contain" />
        </div>
      )}
    </>
  )
}
