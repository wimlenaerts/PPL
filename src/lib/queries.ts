import { useQuery } from '@tanstack/react-query'
import { supabase } from './supabase'
import type { Section, Subject } from './types'

export function useSubjects(includeInactive = false) {
  return useQuery({
    queryKey: ['subjects', includeInactive],
    queryFn: async () => {
      let q = supabase.from('subjects').select('*').order('sort_order').order('code')
      if (!includeInactive) q = q.eq('active', true)
      const { data, error } = await q
      if (error) throw error
      return data as Subject[]
    },
  })
}

export function useSections(subjectId: string | null | undefined) {
  return useQuery({
    queryKey: ['sections', subjectId],
    enabled: !!subjectId,
    queryFn: async () => {
      const { data, error } = await supabase.from('sections').select('*').eq('subject_id', subjectId!).order('sort_order').order('name')
      if (error) throw error
      return data as Section[]
    },
  })
}

export function subjectLabel(subjects: Subject[] | undefined, id: string | null | undefined): string {
  if (!id) return 'Alle vakken'
  const s = subjects?.find((x) => x.id === id)
  return s ? `${s.code} ${s.name}` : '–'
}
