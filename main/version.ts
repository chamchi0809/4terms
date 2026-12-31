/** Release versions only (x.y.z); anything else is never newer. */
export function isNewerVersion(candidate: string, current: string): boolean {
  const parse = (version: string): number[] | null =>
    /^\d+\.\d+\.\d+$/.test(version) ? version.split('.').map(Number) : null
  const next = parse(candidate)
  const installed = parse(current)
  if (!next || !installed) return false
  const index = next.findIndex((part, position) => part !== installed[position])
  return index >= 0 && next[index] > installed[index]
}
