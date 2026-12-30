import assert from "node:assert/strict";

// Keep unsuccessful jobs, abstentions and missing evidence in both denominators.
export function score(ids, rows) {
  assert.equal(ids.length, 5);
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(
    rows.map((r) => r.id),
    ids
  );
  const metrics = ["business", "tests", "delivery"];
  for (const r of rows) {
    assert([0, 1].includes(r.calls));
    assert.equal(r.first.business, r.after.business);
    for (const stage of [r.first, r.after]) {
      for (const key of metrics) assert.equal(typeof stage[key], "boolean");
      if (stage.delivery) assert(stage.business && stage.tests && r.calls === 1);
      if (!r.calls) assert(metrics.every((k) => !stage[k]));
    }
    if (!r.calibrated) assert.deepEqual(r.first, r.after);
    else assert(r.calls === 1 && !r.first.tests && !r.first.delivery);
  }
  const stats = (key) => {
    const first = rows.filter((r) => r.first[key]).length,
      after = rows.filter((r) => r.after[key]).length;
    const pct = (n) => (100 * n) / ids.length;
    return { first, after, firstPercent: pct(first), afterPercent: pct(after) };
  };
  return {
    denominator: ids.length,
    modelCalls: rows.reduce((n, r) => n + r.calls, 0),
    calibrations: rows.filter((r) => r.calibrated).length,
    ...Object.fromEntries(metrics.map((k) => [k, stats(k)])),
  };
}
