/**
 * Fast allocation-free structural equality for JSON-shaped snapshots.
 * Avoids multi-megabyte `JSON.stringify` spikes on the JS thread when comparing
 * incoming workspace/context snapshots on mobile foreground resume.
 */
export function isJsonValueEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) {
    return true;
  }
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object") {
    return false;
  }
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) {
      return false;
    }
    for (let index = 0; index < left.length; index += 1) {
      if (!isJsonValueEqual(left[index], right[index])) {
        return false;
      }
    }
    return true;
  }
  if (Array.isArray(right)) {
    return false;
  }

  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  let leftDefinedCount = 0;
  for (const key in leftRecord) {
    if (!Object.hasOwn(leftRecord, key)) continue;
    const leftValue = leftRecord[key];
    if (leftValue === undefined) continue;
    leftDefinedCount += 1;
    if (!isJsonValueEqual(leftValue, rightRecord[key])) {
      return false;
    }
  }
  let rightDefinedCount = 0;
  for (const key in rightRecord) {
    if (!Object.hasOwn(rightRecord, key)) continue;
    if (rightRecord[key] === undefined) continue;
    rightDefinedCount += 1;
  }
  return leftDefinedCount === rightDefinedCount;
}
