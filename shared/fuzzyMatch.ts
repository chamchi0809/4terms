export interface FuzzyMatch {
  score: number
  positions: number[]
}

const isBoundary = (text: string, index: number): boolean =>
  index === 0 ||
  /[/\\_\-. ]/.test(text[index - 1]) ||
  (/[a-z]/.test(text[index - 1]) && /[A-Z]/.test(text[index]))

function matchFrom(needle: string, text: string, lowered: string, start: number): FuzzyMatch | null {
  const positions: number[] = []
  let score = 0
  let cursor = start
  for (const character of needle) {
    let found = lowered.indexOf(character, cursor)
    if (found === -1) return null
    if (found !== cursor || positions.length === 0) {
      for (let probe = found; probe !== -1; probe = lowered.indexOf(character, probe + 1)) {
        if (!isBoundary(text, probe)) continue
        const rest = needle.slice(positions.length + 1)
        if (isSubsequence(rest, lowered, probe + 1)) found = probe
        break
      }
    }
    if (positions.length > 0 && found === positions[positions.length - 1] + 1) score += 8
    if (isBoundary(text, found)) score += 10
    score += 1
    positions.push(found)
    cursor = found + 1
  }
  return { score: score - positions[0] * 0.1 - text.length * 0.05, positions }
}

function isSubsequence(needle: string, lowered: string, start: number): boolean {
  let cursor = start
  for (const character of needle) {
    const found = lowered.indexOf(character, cursor)
    if (found === -1) return false
    cursor = found + 1
  }
  return true
}

export function fuzzyMatch(query: string, text: string): FuzzyMatch | null {
  const needle = query.toLowerCase().replace(/\s+/g, '')
  if (!needle) return { score: 0, positions: [] }
  const lowered = text.toLowerCase()

  const exact = lowered.lastIndexOf(needle)
  if (exact !== -1) {
    const positions = Array.from({ length: needle.length }, (_, offset) => exact + offset)
    const score = needle.length * 10 + (isBoundary(text, exact) ? 20 : 0) - text.length * 0.05
    return { score, positions }
  }
  return matchFrom(needle, text, lowered, 0)
}

/** A basename hit outranks the same hit spread over directories. */
export function fuzzyMatchPath(query: string, filePath: string): FuzzyMatch | null {
  const baseStart = filePath.lastIndexOf('/') + 1
  if (baseStart > 0 && !query.includes('/')) {
    const inName = fuzzyMatch(query, filePath.slice(baseStart))
    if (inName) {
      return {
        score: inName.score + 50 - baseStart * 0.05,
        positions: inName.positions.map((position) => position + baseStart),
      }
    }
  }
  const inPath = fuzzyMatch(query, filePath)
  return inPath && baseStart === 0 ? { ...inPath, score: inPath.score + 50 } : inPath
}
