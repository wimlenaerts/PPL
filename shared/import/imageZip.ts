/** Afbeeldingen uit een geüpload zip-bestand halen (met limieten). */
import JSZip from 'jszip'
import { cleanImageName } from './excelQuestions'

export const MAX_IMAGES = 300
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' }

export interface ZipImage {
  name: string
  contentType: string
  load: () => Promise<Uint8Array>
}

export async function readImageZip(data: ArrayBuffer | Uint8Array): Promise<{ images: Map<string, ZipImage>; problems: string[] }> {
  let zip: JSZip
  try {
    zip = await JSZip.loadAsync(data)
  } catch {
    throw new Error('Het zip-bestand kon niet gelezen worden')
  }
  const images = new Map<string, ZipImage>()
  const problems: string[] = []
  for (const entry of Object.values(zip.files)) {
    if (entry.dir) continue
    const base = entry.name.split('/').pop() ?? ''
    if (!base || base.startsWith('.') || entry.name.startsWith('__MACOSX/')) continue
    const name = cleanImageName(base)
    const ext = (name.split('.').pop() ?? '').toLowerCase()
    if (!TYPES[ext]) {
      problems.push(`${base} in het zip-bestand is geen afbeelding en wordt genegeerd.`)
      continue
    }
    const size = (entry as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0
    if (size > MAX_IMAGE_BYTES) {
      problems.push(`${base} is groter dan 10 MB en wordt genegeerd.`)
      continue
    }
    if (images.has(name)) {
      problems.push(`${base} komt meer dan eens voor in het zip-bestand; enkel de eerste wordt gebruikt.`)
      continue
    }
    if (images.size >= MAX_IMAGES) throw new Error(`Maximaal ${MAX_IMAGES} afbeeldingen per zip-bestand`)
    images.set(name, {
      name,
      contentType: TYPES[ext],
      load: async () => {
        const bytes = await entry.async('uint8array')
        if (bytes.length > MAX_IMAGE_BYTES) throw new Error(`${base} is groter dan 10 MB`)
        return bytes
      },
    })
  }
  return { images, problems }
}
