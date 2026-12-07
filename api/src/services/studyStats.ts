// The statistics behind the configuration study. Pure functions, so they can be unit tested directly.
//
// Every configuration answers the same questions as the current settings, so they're compared question by
// question (a paired test). Testing dozens of configurations at once, some will look "significant" by luck
// alone; the Benjamini–Hochberg correction keeps the expected share of those false discoveries under alpha.

// Seeded, so a study gives the same p-values every time it runs on the same results (mulberry32)
function seededRandom(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const EXACT_LIMIT = 16; // up to 2^16 sign patterns are counted one by one
export const RANDOM_PATTERNS = 20_000; // beyond that, this many random ones

// Two-sided paired permutation test (sign flipping) on the mean of per-question differences.
//
// If the two configurations were equally good, each question's difference would be as likely to have either
// sign. So flip the signs in every possible way, and count how often the mean difference comes out at least as
// far from 0 as the one observed. That share is the p-value. Questions where both did the same (difference 0)
// can't change sign and add nothing. No assumption about how the differences are distributed, which matters
// here: reciprocal ranks are 0, 1, 1/2, 1/3..., nothing like a bell curve.
export function pairedPermutationTest(differences: number[], seed = 1): { p: number; exact: boolean; nonZero: number } {
  const d = differences.filter((x) => Math.abs(x) > 1e-12);
  const m = d.length;
  if (m === 0) return { p: 1, exact: true, nonZero: 0 };
  const observed = Math.abs(d.reduce((a, b) => a + b, 0));
  const atLeast = (sum: number) => Math.abs(sum) >= observed - 1e-9;

  if (m <= EXACT_LIMIT) {
    let count = 0;
    for (let mask = 0; mask < 1 << m; mask++) {
      let sum = 0;
      for (let i = 0; i < m; i++) sum += mask & (1 << i) ? -d[i] : d[i];
      if (atLeast(sum)) count++;
    }
    return { p: count / (1 << m), exact: true, nonZero: m };
  }

  // Random sign patterns, counting the observed one too, so p is never 0 (Phipson & Smyth, 2010)
  const random = seededRandom(seed);
  let count = 0;
  for (let n = 0; n < RANDOM_PATTERNS; n++) {
    let sum = 0;
    for (let i = 0; i < m; i++) sum += random() < 0.5 ? -d[i] : d[i];
    if (atLeast(sum)) count++;
  }
  return { p: (count + 1) / (RANDOM_PATTERNS + 1), exact: false, nonZero: m };
}

// Benjamini–Hochberg adjusted p-values (q-values), in the same order as the input.
//
// Sort the m p-values; the i-th smallest is multiplied by m / i, then each is lowered to the smallest
// adjusted value at or after it, so the order is kept. A test is significant when its q-value is at most
// alpha, which keeps the expected share of false discoveries among them at most alpha. The same as R's
// p.adjust(p, "BH").
export function benjaminiHochberg(pValues: number[]): number[] {
  const m = pValues.length;
  const order = pValues.map((p, i) => ({ p, i })).sort((a, b) => a.p - b.p);
  const adjusted = new Array<number>(m);
  let running = 1;
  for (let rank = m; rank >= 1; rank--) {
    const { p, i } = order[rank - 1];
    running = Math.min(running, (p * m) / rank);
    adjusted[i] = running;
  }
  return adjusted;
}

export const mean = (values: number[]) => (values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length);
