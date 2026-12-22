export function documentTravel(rows) {
  const observations = rows.map(({ y, max }) => ({
    y, max, connected: true, mixed: false, tops: [300 - y], exposed: y === max,
  }));
  const key = 'b'.repeat(64);
  const document = { index: 0, key, max: rows[0].max, locked: false, secondary: false, fixed: false, primary: false };
  return {
    targetSelection: 'probe-v7',
    ownership: {
      verdict: 'supported', reason: null, root: 'document', probes: [],
      opening: 'a'.repeat(64), key, observations,
      inventory: { roots: [document], height: rows[0].viewport?.[1] ?? 600, fragments: [] },
      inputs: rows.flatMap((row, i) => {
        const delta = row.phase ? row.input : i && row.y - rows[i - 1].y;
        return delta ? [{ before: observations[i - 1], delta }] : [];
      }),
    },
  };
}
