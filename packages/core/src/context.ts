// Input must already be filtered by the authority for tenant, ACL and freshness.
export type Candidate = Readonly<{id:string, score:number, tokens:number}>

export function selectContext(items: readonly Candidate[], capacity:number): string[] {
  const bounded = (v:number) => Number.isInteger(v) && v >= 0 && v <= 2_147_483_647
  if (!bounded(capacity) || items.length > 4096) throw new RangeError("Invalid context bounds")
  const seen = new Set<string>()
  for (const {id,score,tokens} of items) {
    if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,96}$/.test(id) || seen.has(id)
        || !bounded(score) || !bounded(tokens) || tokens === 0) throw new Error("Invalid context candidate")
    seen.add(id)
  }
  const result:string[] = []
  for (const item of [...items].sort((a,b) => b.score-a.score || (a.id < b.id ? -1 : 1))) {
    if (item.tokens > capacity) continue
    result.push(item.id)
    capacity -= item.tokens
  }
  return result
}
