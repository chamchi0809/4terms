import type { SearchMatch, SearchQuery } from '../shared/protocol'

const MAX_PREVIEW_LENGTH = 250
const PREVIEW_LEAD = 30

export function createPattern({ text, isRegex, isCaseSensitive, isWholeWord }: SearchQuery): RegExp {
  const source = isRegex ? text : text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // \b only knows ASCII letters
  const pattern = isWholeWord ? `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])` : source
  return new RegExp(pattern, isCaseSensitive ? 'gu' : 'giu')
}

/** One result per match; `pattern` needs the g flag. */
export function findMatches(content: string, pattern: RegExp, limit: number): SearchMatch[] {
  const matches: SearchMatch[] = []
  const lines = content.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)
  for (let index = 0; index < lines.length && matches.length < limit; index++) {
    const line = lines[index]
    for (const match of line.matchAll(pattern)) {
      if (!match[0]) continue
      const indent = line.length - line.trimStart().length
      const start = Math.max(Math.min(indent, match.index), match.index - PREVIEW_LEAD)
      matches.push({
        line: index + 1,
        column: match.index + 1,
        length: match[0].length,
        preview: line.slice(start, start + MAX_PREVIEW_LENGTH),
        previewStart: match.index - start,
      })
      if (matches.length >= limit) break
    }
  }
  return matches
}
