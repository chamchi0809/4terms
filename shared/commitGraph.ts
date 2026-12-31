export interface GraphLine {
  from: number
  to: number
  color: number
}

export interface GraphRow {
  column: number
  /** Row top edge to its middle. */
  incoming: GraphLine[]
  /** Row middle to its bottom edge. */
  outgoing: GraphLine[]
  width: number
}

export function layoutCommitGraph(commits: { hash: string; parents: string[] }[]): GraphRow[] {
  // lane -> hash expected next in it
  let lanes: (string | null)[] = []

  const freeLane = (): number => {
    const free = lanes.indexOf(null)
    return free === -1 ? lanes.length : free
  }

  return commits.map(({ hash, parents }) => {
    const claimed = lanes.indexOf(hash)
    const column = claimed === -1 ? freeLane() : claimed
    const incoming = lanes.flatMap((expected, lane) =>
      expected === null ? [] : [{ from: lane, to: expected === hash ? column : lane, color: lane }],
    )
    const widthBefore = lanes.length

    lanes = lanes.map((expected) => (expected === hash ? null : expected))
    const passing = lanes.flatMap((expected, lane) =>
      expected === null ? [] : [{ from: lane, to: lane, color: lane }],
    )
    const outgoing = parents.map((parent, parentIndex) => {
      const existing = lanes.indexOf(parent)
      const lane = existing !== -1 ? existing : parentIndex === 0 ? column : freeLane()
      lanes[lane] = parent
      return { from: column, to: lane, color: lane }
    })
    while (lanes.length > 0 && lanes[lanes.length - 1] === null) lanes.pop()

    return {
      column,
      incoming,
      outgoing: [...passing, ...outgoing],
      width: Math.max(widthBefore, lanes.length, column + 1),
    }
  })
}
