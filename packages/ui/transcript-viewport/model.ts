export type VisibleMessage = Readonly<{ id: string; text: string }>
const limit = 500

export function copyVisibleMessages(rows: readonly VisibleMessage[]): VisibleMessage[] | null {
  try {
    if (!Array.isArray(rows)) return null
    const length = Object.getOwnPropertyDescriptor(rows, 'length')?.value
    if (!Number.isInteger(length) || length < 0 || length > limit) return null
    const ids = new Set<string>()
    const copy: VisibleMessage[] = []
    let textSize = 0
    for (let i = 0; i < length; i++) {
      const row = Object.getOwnPropertyDescriptor(rows, String(i))?.value
      if (!row || typeof row !== 'object') return null
      const id = Object.getOwnPropertyDescriptor(row, 'id')?.value
      const text = Object.getOwnPropertyDescriptor(row, 'text')?.value
      if (typeof id !== 'string' || !id || id.length > 160 ||
          typeof text !== 'string' || text.length > 32_768 || ids.has(id)) return null
      textSize += text.length
      if (textSize > 1_000_000) return null
      ids.add(id)
      copy.push({ id, text })
    }
    return copy
  } catch {
    return null
  }
}

export function unseenVisibleMessages(
  previous: readonly VisibleMessage[],
  next: readonly VisibleMessage[],
  unseen: ReadonlySet<string>,
): Set<string> {
  const old = new Set(previous.map(row => row.id))
  let boundary = -1
  for (let i = 0; i < next.length; i++) if (old.has(next[i].id)) boundary = i
  return new Set(next.filter((row, i) =>
    unseen.has(row.id) || (boundary >= 0 && i > boundary && !old.has(row.id)),
  ).map(row => row.id))
}
