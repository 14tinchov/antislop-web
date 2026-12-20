export function documentTravel(rows) {
  return {
    targetSelection: 'probe-v2',
    ownership: {
      verdict: 'supported', reason: null, root: 'document', candidates: 1, probes: [],
      opening: 'a'.repeat(64), key: 'b'.repeat(64),
      observations: rows.map(({ y, max }) => ({
        y, max, connected: true, mixed: false, tops: [300 - y], exposed: y === max,
      })),
    },
  };
}
