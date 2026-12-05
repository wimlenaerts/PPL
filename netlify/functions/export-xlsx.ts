/**
 * Excel-export (enkel admin): de vragen van één vak in het vaste formaat,
 * of een leeg sjabloon. Bevat de juiste antwoorden: enkel voor beheerders.
 */
import { z } from 'zod'
import { writeXlsx } from '../../shared/import/xlsx'
import { questionSheets, type ExportQuestion } from '../../shared/import/excelQuestions'
import { HttpError, handler, readJson, requireCaller } from '../lib/server'

const Body = z.object({ subject_id: z.string().uuid().nullable() })

export default handler(async (req) => {
  const caller = await requireCaller(req, { admin: true })
  const body = Body.parse(await readJson(req, 2_000))
  const { db } = caller

  let questions: ExportQuestion[] = []
  let name = 'sjabloon-vragen'
  if (body.subject_id) {
    const { data: subject } = await db.from('subjects').select('code').eq('id', body.subject_id).maybeSingle()
    if (!subject) throw new HttpError(400, 'Onbekend vak')
    const { data, error } = await db.rpc('admin_export')
    if (error) throw new HttpError(500, 'Export mislukt')
    questions = ((data as { questions: (ExportQuestion & { subject_id: string })[] }).questions)
      .filter((q) => q.subject_id === body.subject_id)
    name = `vragen-vak-${subject.code}-${new Date().toISOString().slice(0, 10)}`
  }

  const bytes = await writeXlsx(questionSheets(questions))
  return new Response(bytes, {
    status: 200,
    headers: {
      'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'Content-Disposition': `attachment; filename="${name}.xlsx"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
})
