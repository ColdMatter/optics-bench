import { lensAbcd } from './lens';
import type { CatalogueLens, GlassLookup } from './types';

/** Wavelength at which a tunable lens's power is quoted and set: its Zemax file's primary wavelength. */
export const DEFAULT_TUNING_WAVELENGTH_NM = 587.6;
export function tuningWavelengthNm(lens: CatalogueLens): number {
  return lens.prescription.designWavelengthNm ?? DEFAULT_TUNING_WAVELENGTH_NM;
}

export type TunableLens = CatalogueLens & { tuning: NonNullable<CatalogueLens['tuning']> };
export const isTunable = (lens: CatalogueLens): lens is TunableLens => lens.tuning !== undefined;

/** Curvature (1/mm) of the adaptive surface. */
export function adaptiveCurvature(lens: TunableLens): number {
  return lens.prescription.surfaces[lens.tuning.surface]!.curvature;
}

/** The lens with its adaptive surface (and any linked to it) at curvature `c`; the input is untouched. */
export function withAdaptiveCurvature(lens: TunableLens, c: number): TunableLens {
  const linked = new Map((lens.tuning.linked ?? []).map((l) => [l.surface, l.scale]));
  const surfaces = lens.prescription.surfaces.map((s, i) => {
    if (i === lens.tuning.surface) return { ...s, curvature: c };
    const scale = linked.get(i);
    return scale === undefined ? s : { ...s, curvature: scale * c };
  });
  return { ...lens, prescription: { ...lens.prescription, surfaces } };
}

/** Paraxial optical power of the whole lens in dioptres (1/m); NaN if a glass is unknown. */
export function lensPowerDpt(lens: CatalogueLens, wavelengthNm: number, glasses: GlassLookup): number {
  if (lens.prescription.surfaces.some((s) => s.glassAfter !== null && !glasses(s.glassAfter))) return NaN;
  return -1000 * lensAbcd(lens, wavelengthNm, glasses)[2];
}

/** Power at the two ends of the curvature range, lowest first. */
export function powerRangeDpt(lens: TunableLens, wavelengthNm: number, glasses: GlassLookup): [number, number] {
  const [c0, c1] = lens.tuning.curvatureRange;
  const p0 = lensPowerDpt(withAdaptiveCurvature(lens, c0), wavelengthNm, glasses);
  const p1 = lensPowerDpt(withAdaptiveCurvature(lens, c1), wavelengthNm, glasses);
  return p0 <= p1 ? [p0, p1] : [p1, p0];
}

/**
 * Adaptive-surface curvature that gives `powerDpt` at `wavelengthNm`, clamped to the curvature range.
 * Power is monotonic in the curvature over the range, so this bisects.
 */
export function curvatureForPower(lens: TunableLens, powerDpt: number, wavelengthNm: number, glasses: GlassLookup): number {
  let [lo, hi] = lens.tuning.curvatureRange;
  const power = (c: number) => lensPowerDpt(withAdaptiveCurvature(lens, c), wavelengthNm, glasses);
  let pLo = power(lo);
  const pHi = power(hi);
  if (!Number.isFinite(pLo) || !Number.isFinite(pHi)) return adaptiveCurvature(lens);
  const rising = pHi >= pLo;
  if (rising ? powerDpt <= pLo : powerDpt >= pLo) return lo;
  if (rising ? powerDpt >= pHi : powerDpt <= pHi) return hi;
  for (let i = 0; i < 60; i++) {
    const mid = (lo + hi) / 2;
    const pMid = power(mid);
    if (pMid === powerDpt) return mid;
    if (pMid < powerDpt === rising) {
      lo = mid;
      pLo = pMid;
    } else hi = mid;
  }
  return (lo + hi) / 2;
}
