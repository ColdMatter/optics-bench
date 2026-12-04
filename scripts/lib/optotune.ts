// Pure parsing for scripts/build-optotune.ts: Optotune Zemax models and AGF glass catalogues.
import { parseZmx } from '../../src/engine/zmx';
import type { GlassData, LensPrescription, LensTuning } from '../../src/engine/types';

export interface Model {
  partNumber: string;
  /** The .zmx, relative to the folder; or, with `archive`, the name of the .zmx inside that .zar. */
  zmx: string;
  archive?: string;
}

// Fraunhofer d, F and C lines (µm), which define a model glass's nd and Abbe number.
const D_LINE = 0.5875618;
const F_LINE = 0.4861327;
const C_LINE = 0.6562725;
const MODEL_GLASS_RANGE_UM: [number, number] = [0.38, 1.0];

/**
 * A Zemax model glass (index nd, Abbe number vd) as n² = A + B/λ², with A and B solved so that
 * n(d) = nd and n(F) − n(C) = (nd − 1)/vd exactly.
 */
export function modelGlass(name: string, nd: number, vd: number): GlassData {
  const [xd, xF, xC] = [D_LINE ** -2, F_LINE ** -2, C_LINE ** -2];
  const target = (nd - 1) / vd;
  // With n(d) fixed, n(F) − n(C) grows with B; bisect for it.
  const spread = (b: number) => Math.sqrt(nd * nd + b * (xF - xd)) - Math.sqrt(nd * nd + b * (xC - xd));
  let [lo, hi] = [0, 1];
  while (spread(hi) < target) hi *= 2;
  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    if (spread(mid) < target) lo = mid;
    else hi = mid;
  }
  const b = (lo + hi) / 2;
  return { name, formula: 3, coefficients: [nd * nd - b * xd, b, -2], rangeUm: MODEL_GLASS_RANGE_UM };
}

/** Replaces each `GLAS ___BLANK … nd vd` model glass with a named glass, returning those glasses. */
export function replaceModelGlasses(text: string): { text: string; glasses: Record<string, GlassData> } {
  const glasses: Record<string, GlassData> = {};
  const replaced = text.replace(/^(\s*GLAS\s+)___BLANK\s+\S+\s+\S+\s+(\S+)\s+(\S+).*$/gm, (_, lead: string, ndText: string, vdText: string) => {
    const [nd, vd] = [Number(ndText), Number(vdText)];
    if (!(nd > 1) || !(vd > 0)) throw new Error(`model glass with nd ${ndText}, vd ${vdText}`);
    const name = `MODEL_${nd.toFixed(5)}_${vd.toFixed(2)}`;
    glasses[name] = modelGlass(name, nd, vd);
    return `${lead}${name}`;
  });
  return { text: replaced, glasses };
}

const SOURCE_URL = 'https://www.optotune.com/software-download/';
// Configurations that bound the nominal drive range (Optotune Lens Driver 4) when the file names them.
const NOMINAL_MIN = /min el-e-4/i;
const NOMINAL_MAX = /max el-e-4/i;

export interface OptotuneLens {
  prescription: LensPrescription;
  tuning: LensTuning;
}

/** Zemax AGF catalogue → engine glasses. Only the formulas the Optotune catalogues use are converted. */
export function parseAgf(text: string): Record<string, GlassData> {
  const glasses: Record<string, GlassData> = {};
  let name: string | null = null;
  let formula = 0;
  let coefficients: number[] = [];
  for (const line of text.split(/\r?\n/)) {
    const [keyword, ...args] = line.trim().split(/\s+/);
    if (keyword === 'NM') {
      name = args[0] ?? null;
      formula = Number(args[1]);
    } else if (keyword === 'CD' && name) {
      coefficients = args.map(Number);
    } else if (keyword === 'LD' && name) {
      const rangeUm: [number, number] = [Number(args[0]), Number(args[1])];
      const c = coefficients;
      if (formula === 1) {
        // Schott: n² = a0 + a1 λ² + a2 λ⁻² + a3 λ⁻⁴ + a4 λ⁻⁶ + a5 λ⁻⁸
        glasses[name] = { name, formula: 3, coefficients: [c[0]!, c[1]!, 2, c[2]!, -2, c[3]!, -4, c[4]!, -6, c[5]!, -8], rangeUm };
      } else if (formula === 2) {
        // Sellmeier 1: n² − 1 = Σ K λ² / (λ² − L)
        glasses[name] = { name, formula: 2, coefficients: [0, c[0]!, c[1]!, c[2]!, c[3]!, c[4]!, c[5]!], rangeUm };
      }
      name = null;
    }
  }
  return glasses;
}

/** Adaptive surface (Zemax number), its curvature in each configuration, and the configuration names. */
export function parseConfigurations(text: string) {
  const names = new Map<number, string>();
  const curvatures = new Map<number, Map<number, number>>();
  const pickups = new Map<number, { from: number; scale: number }>();
  let firstGlassSurface: number | null = null;
  let surface = -1;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    const [keyword, ...args] = trimmed.split(/\s+/);
    if (keyword === 'SURF') surface = Number(args[0]);
    else if (keyword === 'GLAS' && firstGlassSurface === null) firstGlassSurface = surface;
    else if (keyword === 'CURV' && args[1] === '4') pickups.set(surface, { from: Number(args[2]), scale: Number(args[3] ?? 1) });
    else if (keyword === 'MOFF') {
      const label = /"([^"]*)"/.exec(trimmed)?.[1];
      if (label) names.set(Number(args[1]), label);
    } else if (keyword === 'CRVT') {
      const s = Number(args[0]);
      const byConfig = curvatures.get(s) ?? new Map<number, number>();
      byConfig.set(Number(args[1]), Number(args[2]));
      curvatures.set(s, byConfig);
    }
  }
  if (curvatures.size !== 1) throw new Error(`expected one surface with a curvature per configuration, found ${curvatures.size}`);
  if (firstGlassSurface === null) throw new Error('no glass surfaces');
  const [adaptive, byConfig] = [...curvatures][0]!;
  const linkedTo = [...pickups].filter(([, p]) => p.from === adaptive).map(([s, p]) => ({ surface: s, scale: p.scale }));
  return { adaptive, firstGlassSurface, byConfig, names, linkedTo };
}

export function buildModel(model: Model, text: string): OptotuneLens {
  const prescription = parseZmx(text, 'Optotune');
  const { adaptive, firstGlassSurface, byConfig, names, linkedTo } = parseConfigurations(text);
  const inLens = (zemaxSurface: number) => {
    const i = zemaxSurface - firstGlassSurface;
    if (i < 0 || i >= prescription.surfaces.length) throw new Error(`surface ${zemaxSurface} is outside the lens`);
    return i;
  };
  const surface = inLens(adaptive);
  const linked = linkedTo.map((l) => ({ surface: inLens(l.surface), scale: l.scale }));
  const configOf = (pattern: RegExp) => [...names].find(([, label]) => pattern.test(label))?.[0];
  const [minConfig, maxConfig] = [configOf(NOMINAL_MIN), configOf(NOMINAL_MAX)];
  const values = [...byConfig.values()];
  const range: [number, number] =
    minConfig !== undefined && maxConfig !== undefined
      ? [byConfig.get(minConfig)!, byConfig.get(maxConfig)!]
      : [Math.min(...values), Math.max(...values)];
  range.sort((a, b) => a - b);
  // Start flat (no power from the membrane) when that is in range.
  const start = Math.min(range[1], Math.max(range[0], 0));
  const scaleOf = new Map(linked.map((l) => [l.surface, l.scale]));
  const surfaces = prescription.surfaces.map((s, i) => {
    if (i === surface) return { ...s, curvature: start };
    const scale = scaleOf.get(i);
    return scale === undefined ? s : { ...s, curvature: scale * start };
  });
  const tuning: LensTuning = { surface, curvatureRange: range };
  return {
    prescription: { ...prescription, partNumber: model.partNumber, sourceRef: SOURCE_URL, surfaces },
    tuning: linked.length ? { ...tuning, linked } : tuning,
  };
}
