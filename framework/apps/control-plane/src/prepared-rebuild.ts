// Only the clean checkout and offline dependencies may overlap the blind check.
// The checkout owns its own cleanup. Always wait for both paths on failure.
export async function prepareWhileChecking<T, U>(
  verify: () => Promise<T>,
  accepted: (result: T) => boolean,
  prepare: (beforeUse: () => Promise<number>) => Promise<U>
): Promise<{ check: T; proof?: U }> {
  const checked = Promise.resolve()
    .then(verify)
    .then((check) => ({ check, pass: accepted(check), at: performance.now() }));
  let cleared = false;
  const ready = async () => {
    const result = await checked;
    if (!result.pass) throw new Error("独立验收未通过，禁止应用候选");
    cleared = true;
    return result.at;
  };
  const [gate, rebuild] = await Promise.allSettled([checked, Promise.resolve().then(() => prepare(ready))]);
  if (gate.status === "rejected") throw gate.reason;
  const { check, pass } = gate.value;
  if (!pass) return { check };
  if (rebuild.status === "rejected") throw rebuild.reason;
  if (!cleared) throw new Error("隔离工程未核对独立验收结果");
  return { check, proof: rebuild.value };
}
