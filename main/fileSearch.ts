import * as fs from 'fs'
import * as path from 'path'
import { Worker } from 'worker_threads'
import type { HostResponse, SearchQuery, SearchResult } from '../shared/protocol'

const TIMEOUT_MS = 30_000

export interface SearchJob {
  folder: string
  files: string[]
  query: SearchQuery
}

/** Runs in a worker: a pathological regular expression can only be stopped by killing it. */
export class FileSearch {
  private worker: Worker | null = null
  private latest = 0

  /** Replaces the running search; an empty text only stops it. */
  async search(
    folder: string,
    listFiles: () => Promise<string[]>,
    query: SearchQuery,
  ): Promise<SearchResult> {
    this.cancel()
    const request = this.latest
    const nothing: SearchResult = { files: [], matchCount: 0, isTruncated: false }
    if (!query.text) return nothing
    const files = (await listFiles()).sort((left, right) => left.localeCompare(right))
    if (request !== this.latest) return nothing

    // as text: a worker cannot load its file from inside app.asar
    const source = await fs.promises.readFile(path.join(__dirname, 'searchWorker.js'), 'utf8')
    if (request !== this.latest) return nothing
    const job: SearchJob = { folder, files, query }
    const worker = new Worker(source, { eval: true, workerData: job })
    this.worker = worker
    const timer = setTimeout(() => void worker.terminate(), TIMEOUT_MS)
    try {
      return await new Promise<SearchResult>((resolve, reject) => {
        worker.once('message', (response: HostResponse) =>
          'error' in response
            ? reject(new Error(response.error))
            : resolve(response.value as SearchResult),
        )
        worker.once('error', reject)
        worker.once('exit', () => reject(new Error('The search was stopped.')))
      })
    } finally {
      clearTimeout(timer)
      void worker.terminate()
      if (this.worker === worker) this.worker = null
    }
  }

  cancel(): void {
    this.latest++
    void this.worker?.terminate()
    this.worker = null
  }
}
