/** Zero-based, half-open line spans of one diff hunk. */
export interface LineChange {
  originalStart: number
  originalEnd: number
  modifiedStart: number
  modifiedEnd: number
}

export interface LineRange {
  start: number
  end: number
}

/** `git diff --unified=0` */
export function parseLineChanges(diff: string): LineChange[] {
  return [...diff.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm)].map((match) => {
    // an empty side names the line before it
    const span = (start: string, count = '1'): [number, number] => {
      const first = Number(count) === 0 ? Number(start) : Number(start) - 1
      return [first, first + Number(count)]
    }
    const [originalStart, originalEnd] = span(match[1], match[2])
    const [modifiedStart, modifiedEnd] = span(match[3], match[4])
    return { originalStart, originalEnd, modifiedStart, modifiedEnd }
  })
}

function mergeRanges(ranges: LineRange[]): LineRange[] {
  const merged: LineRange[] = []
  for (const range of [...ranges].sort((left, right) => left.start - right.start)) {
    const last = merged[merged.length - 1]
    if (last && range.start <= last.end) last.end = Math.max(last.end, range.end)
    else merged.push({ ...range })
  }
  return merged
}

/** Changes touched by modified-side ranges, cut down to those lines unless isWhole. */
export function selectLineChanges(
  changes: LineChange[],
  ranges: LineRange[],
  isWhole = false,
): LineChange[] {
  const selected = mergeRanges(ranges)
  return changes.flatMap((change) => {
    const { originalStart, originalEnd, modifiedStart, modifiedEnd } = change
    if (modifiedStart === modifiedEnd) {
      return selected.some(({ start, end }) => start <= modifiedStart && end >= modifiedStart)
        ? [change]
        : []
    }
    const pieces = selected
      .map(({ start, end }) => ({
        modifiedStart: Math.max(start, modifiedStart),
        modifiedEnd: Math.min(end, modifiedEnd),
      }))
      .filter((piece) => piece.modifiedStart < piece.modifiedEnd)
    if (pieces.length === 0) return []
    if (isWhole) return [change]
    const isAligned = originalEnd - originalStart === modifiedEnd - modifiedStart
    return pieces.map((piece, index) => {
      if (isAligned) {
        const offset = originalStart - modifiedStart
        return {
          ...piece,
          originalStart: piece.modifiedStart + offset,
          originalEnd: piece.modifiedEnd + offset,
        }
      }
      return { ...piece, originalStart: index === 0 ? originalStart : originalEnd, originalEnd }
    })
  })
}

export function invertLineChanges(changes: LineChange[]): LineChange[] {
  return changes.map((change) => ({
    originalStart: change.modifiedStart,
    originalEnd: change.modifiedEnd,
    modifiedStart: change.originalStart,
    modifiedEnd: change.originalEnd,
  }))
}

const linesOf = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g) ?? []

/** `original` with the changes taken from `modified`; line endings follow `original`. */
export function applyLineChanges(original: string, modified: string, changes: LineChange[]): string {
  const originalLines = linesOf(original)
  const modifiedLines = linesOf(modified)
  const newline = (original || modified).includes('\r\n') ? '\r\n' : '\n'
  const result: string[] = []
  let position = 0
  for (const change of changes) {
    result.push(
      ...originalLines.slice(position, change.originalStart),
      ...modifiedLines
        .slice(change.modifiedStart, change.modifiedEnd)
        .map((line) => line.replace(/\r?\n$/, newline)),
    )
    position = change.originalEnd
  }
  result.push(...originalLines.slice(position))
  return result
    .map((line, index) => (index < result.length - 1 && !line.endsWith('\n') ? line + newline : line))
    .join('')
}
