export async function runPairs(cases, run) {
  const pending = cases.entries();
  const results = [];
  const failures = [];
  async function worker() {
    for (const [index, item] of pending) {
      try {
        results[index] = await run(item);
      } catch (cause) {
        failures.push(new Error(item.name ?? item, { cause }));
      }
    }
  }
  await Promise.all([worker(), worker()]);
  if (failures.length) throw new AggregateError(failures, 'Journey checks failed');
  return results;
}
