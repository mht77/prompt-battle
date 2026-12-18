import { useMemo } from 'react'
import { useStore } from './store'

const NO_IDS = []

export function useThread(key) {
  const thread = useStore((state) => state.threads[key])
  const all = useStore((state) => state.generations)
  const ids = thread?.ids ?? NO_IDS
  const status = thread?.status ?? 'loading'

  return useMemo(() => {
    const generations = ids.map((id) => all[id]).filter(Boolean)
    return {
      status,
      generations,
      pending: generations.some((generation) => generation.status === 'pending'),
      latest: generations.findLast((generation) => generation.status === 'done') ?? null,
    }
  }, [ids, all, status])
}
