import { CHUNK_OVERLAP, CHUNK_SIZE } from "./documentService";

// The settings the configuration study varies. Every combination is one configuration
export type Grid = { chunkSizes: number[]; overlaps: number[]; ks: number[]; efSearches: number[] };
export type Config = { chunkSize: number; overlap: number; k: number; ef: number };

// What the Ask page uses today: every configuration is compared with this one
export const BASELINE: Config = { chunkSize: CHUNK_SIZE, overlap: CHUNK_OVERLAP, k: 5, ef: 50 };

// 4 chunk sizes × 3 overlaps × 3 values of k × 2 of efSearch = 72 configurations, 12 chunkings to embed.
// 200 words is the size the project started with, before the model's 256-token limit was measured
export const DEFAULT_GRID: Grid = { chunkSizes: [80, 120, 160, 200], overlaps: [0, 20, 40], ks: [3, 5, 10], efSearches: [10, 50] };

const LIMITS: Record<keyof Grid, [number, number]> = {
  chunkSizes: [20, 400],
  overlaps: [0, 200],
  ks: [1, 20],
  efSearches: [1, 500],
};
const LABELS: Record<keyof Grid, string> = { chunkSizes: "Chunk sizes", overlaps: "Overlaps", ks: "Values of k", efSearches: "efSearch values" };
const BASELINE_KEY: Record<keyof Grid, keyof Config> = { chunkSizes: "chunkSize", overlaps: "overlap", ks: "k", efSearches: "ef" };
const MAX_VALUES = 6; // per setting
export const MAX_CHUNKINGS = 16; // each one is embedded: about 10 s for the student handbook
export const MAX_CONFIGS = 300;

// The (chunk size, overlap) pairs to embed. An overlap as long as the chunk can't be used
export function chunkingsOf(grid: Grid) {
  return grid.chunkSizes.flatMap((chunkSize) => grid.overlaps.filter((overlap) => overlap < chunkSize).map((overlap) => ({ chunkSize, overlap })));
}

export function configsOf(grid: Grid): Config[] {
  return chunkingsOf(grid).flatMap(({ chunkSize, overlap }) => grid.ks.flatMap((k) => grid.efSearches.map((ef) => ({ chunkSize, overlap, k, ef }))));
}

export const isBaseline = (c: Config) =>
  c.chunkSize === BASELINE.chunkSize && c.overlap === BASELINE.overlap && c.k === BASELINE.k && c.ef === BASELINE.ef;

// Checks the grid a request asks for: whole numbers within limits, each value once, sorted. The baseline's
// value is added to each setting, so the current configuration is always there to compare with
export function readGrid(body: unknown): { grid: Grid; error?: undefined } | { grid?: undefined; error: string } {
  const raw = (body ?? {}) as Record<string, unknown>;
  const grid = {} as Grid;
  for (const key of Object.keys(LIMITS) as (keyof Grid)[]) {
    const values = raw[key] ?? DEFAULT_GRID[key];
    const [min, max] = LIMITS[key];
    if (!Array.isArray(values) || !values.every((v) => Number.isInteger(v) && v >= min && v <= max)) {
      return { error: `${LABELS[key]} must be whole numbers from ${min} to ${max}` };
    }
    grid[key] = [...new Set([...values, BASELINE[BASELINE_KEY[key]]])].sort((a, b) => a - b);
    if (grid[key].length > MAX_VALUES + 1) return { error: `Choose at most ${MAX_VALUES} ${LABELS[key].toLowerCase()}` };
  }
  const chunkings = chunkingsOf(grid).length;
  if (chunkings > MAX_CHUNKINGS) return { error: `That's ${chunkings} chunkings to embed; choose at most ${MAX_CHUNKINGS}` };
  const configs = configsOf(grid).length;
  if (configs > MAX_CONFIGS) return { error: `That's ${configs} configurations; choose at most ${MAX_CONFIGS}` };
  return { grid };
}
