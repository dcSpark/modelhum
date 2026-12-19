export const TAG = /^v(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.]+)?$/;

/** Only two numbered builds can trigger an app restart. A source build reports "dev". */
export function isNewerBuild(latest: string, current: string): boolean {
  return TAG.test(`v${current}`) && isNewer(`v${latest}`, current);
}

export function isNewer(latest: string, current: string): boolean {
  const there = TAG.exec(latest);
  const here = TAG.exec(current.startsWith("v") ? current : `v${current}`);
  if (!there) return false;
  if (!here) return true;
  for (const part of [1, 2, 3]) {
    const difference = Number(there[part]) - Number(here[part]);
    if (difference !== 0) return difference > 0;
  }
  if (there[4] === undefined || here[4] === undefined) return there[4] === undefined && here[4] !== undefined;
  return laterPrerelease(there[4].slice(1), here[4].slice(1));
}

/** Semantic Versioning's order of two prerelease parts, such as dev.10 after dev.9: https://semver.org/#spec-item-11 */
function laterPrerelease(there: string, here: string): boolean {
  const a = there.split("."), b = here.split(".");
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i], y = b[i];
    if (x === undefined || y === undefined) return y === undefined;
    if (x === y) continue;
    const xNumber = /^\d+$/.test(x), yNumber = /^\d+$/.test(y);
    if (xNumber && yNumber) return Number(x) > Number(y);
    if (xNumber || yNumber) return yNumber;
    return x > y;
  }
  return false;
}
