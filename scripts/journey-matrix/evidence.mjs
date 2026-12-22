export function documentTravel(rows) {
  const observations = rows.map(({ y, max }) => ({
    y, max, connected: true, mixed: false, tops: [300 - y], exposed: y === max,
  }));
  return {
    targetSelection: 'bound-v1',
    ownership: {
      verdict: 'supported', reason: null, root: 'document', binding: 'supplied', observations,
      inputs: rows.flatMap((row, i) => {
        const delta = row.phase ? row.input : i && row.y - rows[i - 1].y;
        return delta ? [{ before: observations[i - 1], delta }] : [];
      }),
    },
  };
}
