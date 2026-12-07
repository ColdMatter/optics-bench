import { cadd, cdiv, cmul, type Complex } from './complex';
import { hasPower, localHitHeight, opticAbcd, opticExtent } from './optic';
import { launchRays, sortedByAxialStart, traceRayCollecting } from './trace';
import type {
  GaussianSegment,
  GaussianSource,
  GaussianTrace,
  GaussianWarning,
  GlassLookup,
  Optic,
  Ray,
  Setup,
  Waist,
} from './types';
import type { InteractionResult } from './lens';
import { makeGlassLookup } from './glass';

const NM_TO_MM = 1e-6;
const COLLIMATED_RAYLEIGH_MM = 1e5;
const CLIP_FRACTION = 0.8;
const TILT_LIMIT_DEG = 3;

const effectiveWavelengthMm = (wavelengthNm: number, m2: number) => m2 * wavelengthNm * NM_TO_MM;

/** w² = (M²λ/π) / Im(−1/q) */
function radiusFromQ(q: Complex, lambdaEffMm: number): number {
  const inv = cdiv({ re: -1, im: 0 }, q);
  return Math.sqrt(lambdaEffMm / Math.PI / inv.im);
}

function applyAbcd(q: Complex, [a, b, c, d]: [number, number, number, number]): Complex {
  return cdiv(cadd(cmul({ re: a, im: 0 }, q), { re: b, im: 0 }), cadd(cmul({ re: c, im: 0 }, q), { re: d, im: 0 }));
}

function clearApertureMm(o: Optic): number {
  switch (o.kind) {
    case 'lens':
      return 2 * Math.min(...o.prescription.surfaces.map((s) => s.semiDiameterMm));
    case 'ideal':
    case 'slm':
      return o.apertureMm;
    case 'aperture':
      return o.diameterMm;
    case 'screen':
      return Infinity;
  }
}

export function traceGaussian(
  source: GaussianSource,
  optics: Optic[],
  wavelengthNm: number,
  glasses: GlassLookup,
  endZ: number,
): GaussianTrace {
  const lambdaEff = effectiveWavelengthMm(wavelengthNm, source.m2);
  const rayleigh = (Math.PI * source.waistRadiusMm ** 2) / lambdaEff;
  const ahead = sortedByAxialStart(optics.filter((o) => opticExtent(o)[0] >= source.z));
  const start = launchRays(source, ahead, wavelengthNm)[0]!;

  const visits: { optic: Optic; rayIn: Ray; result: InteractionResult }[] = [];
  const centre = traceRayCollecting(start, ahead, glasses, endZ, undefined, (optic, rayIn, result) =>
    visits.push({ optic, rayIn, result }),
  );

  const segments: GaussianSegment[] = [];
  const waists: Waist[] = [
    { afterOpticId: null, z: source.waistZ, radiusMm: source.waistRadiusMm, collimated: rayleigh > COLLIMATED_RAYLEIGH_MM },
  ];
  const warnings: GaussianWarning[] = [];

  let q: Complex = { re: source.z - source.waistZ, im: rayleigh };
  let zPrev = source.z;
  let pointPrev: [number, number] = [start.z, start.y];
  let rayPrev: Ray = start;
  let stopped = false;
  for (const { optic, rayIn, result } of visits) {
    const [entryZ, exitZ] = opticExtent(optic);
    if (entryZ >= endZ) break;
    const entryPoint = result.points[0];
    if (entryPoint) {
      segments.push({ zStart: zPrev, zEnd: entryZ, qStart: q, centre: [pointPrev, entryPoint] });
    }
    q = { re: q.re + Math.max(entryZ - zPrev, 0), im: q.im };

    if (2 * radiusFromQ(q, lambdaEff) > CLIP_FRACTION * clearApertureMm(optic)) {
      warnings.push({ kind: 'clipped', opticId: optic.id });
    }
    if ('tiltDeg' in optic && Math.abs(optic.tiltDeg) > TILT_LIMIT_DEG) {
      warnings.push({ kind: 'tilted', opticId: optic.id });
    }
    if (!result.ray) {
      stopped = true;
      break;
    }
    rayPrev = result.ray;

    q = applyAbcd(q, opticAbcd(optic, wavelengthNm, localHitHeight(optic, rayIn), glasses));
    zPrev = exitZ;
    pointPrev = result.points[result.points.length - 1] ?? pointPrev;
    if (hasPower(optic)) {
      waists.push({
        afterOpticId: optic.id,
        z: exitZ - q.re,
        radiusMm: Math.sqrt((q.im * lambdaEff) / Math.PI),
        collimated: q.im > COLLIMATED_RAYLEIGH_MM,
      });
    }
  }

  if (!stopped && endZ > zPrev) {
    const endPoint: [number, number] = [endZ, rayPrev.y + ((endZ - rayPrev.z) / rayPrev.dz) * rayPrev.dy];
    segments.push({ zStart: zPrev, zEnd: endZ, qStart: q, centre: [pointPrev, endPoint] });
  }
  return { sourceId: source.id, wavelengthNm, m2: source.m2, centre, segments, waists, warnings };
}

export function radiusAt(trace: GaussianTrace, z: number): number | null {
  const segment = trace.segments.find((s) => z >= s.zStart && z <= s.zEnd);
  if (!segment) return null;
  const q = { re: segment.qStart.re + (z - segment.zStart), im: segment.qStart.im };
  return radiusFromQ(q, effectiveWavelengthMm(trace.wavelengthNm, trace.m2));
}

export function traceGaussians(setup: Setup, endZ: number): GaussianTrace[] {
  const glasses = makeGlassLookup(setup.glasses);
  return setup.sources.flatMap((source) =>
    source.kind === 'gaussian'
      ? source.wavelengthsNm.map((nm) => traceGaussian(source, setup.optics, nm, glasses, endZ))
      : [],
  );
}

// Within a segment, w²(z) = (λ_eff/(π b))·((z + c)² + b²), with b = Im q and c = Re q₀ − z₀.
function widthSquaredCoefficients(trace: GaussianTrace, s: GaussianTrace['segments'][number]): [number, number, number] {
  const k = effectiveWavelengthMm(trace.wavelengthNm, trace.m2) / (Math.PI * s.qStart.im);
  const c = s.qStart.re - s.zStart;
  return [k, 2 * k * c, k * (c * c + s.qStart.im * s.qStart.im)];
}

/** Where a beam is round: isolated z, stretches where w_x = w_y throughout, and whether that is all of it. */
export interface RoundRegions {
  /** Ascending z of isolated crossings (or touches) of w_x and w_y. */
  points: number[];
  /** Ascending, merged [start, end] stretches where the two widths are equal throughout. */
  stretches: [number, number][];
  /** The beam is round everywhere both planes' traces cover. */
  everywhere: boolean;
}

/** Where the beam is round (w_x = w_y), inside the stretches both traces cover. */
export function roundRegions(y: GaussianTrace, x: GaussianTrace): RoundRegions {
  const points: number[] = [];
  const stretches: [number, number][] = [];
  for (const sy of y.segments) {
    for (const sx of x.segments) {
      const lo = Math.max(sy.zStart, sx.zStart);
      const hi = Math.min(sy.zEnd, sx.zEnd);
      if (!(lo <= hi)) continue;
      const cy = widthSquaredCoefficients(y, sy);
      const cx = widthSquaredCoefficients(x, sx);
      const [a, b, c] = [cx[0] - cy[0], cx[1] - cy[1], cx[2] - cy[2]];
      // Scale of the terms over this stretch, to judge "equal throughout" and "not quadratic" relatively.
      const zScale = Math.max(Math.abs(lo), Math.abs(hi), 1);
      const size = Math.max(...cy.map((v, i) => Math.abs(v) * zScale ** (2 - i)));
      const tol = 1e-12 * size;
      const inside = (z: number) => z >= lo - 1e-9 && z <= hi + 1e-9;
      if (Math.abs(a) * zScale ** 2 <= tol && Math.abs(b) * zScale <= tol) {
        if (Math.abs(c) > tol) continue;
        const last = stretches[stretches.length - 1];
        if (last && lo <= last[1] + 1e-9) last[1] = Math.max(last[1], hi);
        else stretches.push([lo, hi]);
        continue;
      }
      let found: number[];
      if (Math.abs(a) * zScale ** 2 <= tol) found = [-c / b];
      else {
        const disc = b * b - 4 * a * c;
        // A beam that is round only where the widths touch (at a shared waist, say) has a double root;
        // rounding leaves its discriminant a hair either side of zero.
        // The difference's coefficients carry the rounding of each plane's own, so judge zero against those.
        const discTol = 1e-12 * Math.max(b * b, Math.abs(4 * a * c), ...[cy, cx].map(([p0, p1, p2]) => Math.max(p1 * p1, Math.abs(4 * p0 * p2))));
        if (disc < -discTol) continue;
        if (disc <= discTol) found = [-b / (2 * a)];
        else {
          // The stable pair: no cancellation between b and √disc.
          const q = -0.5 * (b + Math.sign(b || 1) * Math.sqrt(disc));
          found = q === 0 ? [0] : [q / a, c / q];
        }
      }
      for (const z of found) if (inside(z)) points.push(Math.min(Math.max(z, lo), hi));
    }
  }
  // A crossing at the edge of a stretch is part of it; one found twice (at a shared boundary) counts once.
  const inStretch = (z: number) => stretches.some(([lo, hi]) => z >= lo - 1e-9 && z <= hi + 1e-9);
  const distinct = points
    .filter((z) => !inStretch(z))
    .sort((p, r) => p - r)
    .filter((z, i, all) => i === 0 || Math.abs(z - all[i - 1]!) > 1e-9);
  const start = Math.max(y.segments[0]?.zStart ?? Infinity, x.segments[0]?.zStart ?? Infinity);
  const end = Math.min(y.segments.at(-1)?.zEnd ?? -Infinity, x.segments.at(-1)?.zEnd ?? -Infinity);
  const everywhere = stretches.length === 1 && stretches[0]![0] <= start + 1e-9 && stretches[0]![1] >= end - 1e-9;
  return { points: distinct, stretches, everywhere };
}

/** Ascending z where the beam's widths cross or touch; a stretch where they are equal throughout isn't listed (see `roundRegions`). */
export function roundAt(y: GaussianTrace, x: GaussianTrace): number[] {
  return roundRegions(y, x).points;
}

/** w_min/w_max at z, or null where either plane's beam doesn't reach. */
export function ellipticityAt(y: GaussianTrace, x: GaussianTrace, z: number): number | null {
  const wy = radiusAt(y, z);
  const wx = radiusAt(x, z);
  if (wy === null || wx === null) return null;
  return Math.min(wx, wy) / Math.max(wx, wy);
}
