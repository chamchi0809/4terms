import * as fs from 'fs'
import * as path from 'path'
import { parentPort, workerData } from 'worker_threads'
import type { SearchResult } from '../shared/protocol'
import type { SearchJob } from './fileSearch'
import { createPattern, findMatches } from './textSearch'
import { looksBinary } from './workspaceFiles'

const MAX_FILE_BYTES = 5 * 1024 * 1024
const MAX_MATCHES = 2000
const PARALLEL_READS = 16

async function readText(filePath: string): Promise<string | null> {
  try {
    const stats = await fs.promises.stat(filePath)
    if (!stats.isFile() || stats.size > MAX_FILE_BYTES) return null
    const bytes = await fs.promises.readFile(filePath)
    return looksBinary(bytes) ? null : bytes.toString('utf8')
  } catch {
    return null
  }
}

async function search({ folder, files, query }: SearchJob): Promise<SearchResult> {
  const pattern = createPattern(query)
  const result: SearchResult = { files: [], matchCount: 0, isTruncated: false }
  for (let start = 0; start < files.length; start += PARALLEL_READS) {
    const batch = files.slice(start, start + PARALLEL_READS)
    const contents = await Promise.all(batch.map((file) => readText(path.join(folder, file))))
    for (const [index, content] of contents.entries()) {
      if (!content) continue
      // one more than fits tells a full list from a cut one
      const room = MAX_MATCHES - result.matchCount
      const matches = findMatches(content, pattern, room + 1)
      result.isTruncated = matches.length > room
      const kept = matches.slice(0, room)
      if (kept.length > 0) result.files.push({ path: batch[index], matches: kept })
      result.matchCount += kept.length
      if (result.isTruncated) return result
    }
  }
  return result
}

search(workerData as SearchJob).then(
  (result) => parentPort?.postMessage({ value: result }),
  (error: Error) => parentPort?.postMessage({ error: error.message }),
)
