// The engine as the Python package (python/optics_bench) sees it: `npm run build:python` bundles this file into
// python/optics_bench/engine.js, which the package runs in an embedded V8. Every call takes and returns JSON text,
// so the setup a notebook computes with goes through the same parseSetup and engine code as the app.
import { wavelengthColour } from './ui/colours';
import { focusPerWavelength, focusShiftCurve, screenMagnifications, screenStats } from './engine/focus';
import { radiusAt, roundRegions, traceGaussian } from './engine/gaussian';
import { parseSetup, serialiseSetup } from './engine/io';
import { opticExtent } from './engine/optic';
import { projectToPlane } from './engine/planes';
import { solve, type Target, type Variable } from './engine/solver';
import { defaultEndZ, lookupFor, traceSetup } from './engine/trace';
import type { GaussianSource, GaussianTrace, Id, Plane, Setup, Source } from './engine/types';

// The solver's time limit reads performance.now(), which an embedded V8 doesn't provide.
(globalThis as { performance?: { now(): number } }).performance ??= { now: () => Date.now() };

function source(setup: Setup, id: Id): Source {
  const found = setup.sources.find((s) => s.id === id);
  if (!found) throw new Error(`No source with id "${id}"`);
  return found;
}

function gaussianTrace(setup: Setup, sourceId: Id, wavelengthNm: number, endZ: number): GaussianTrace {
  const s = source(setup, sourceId);
  if (s.kind !== 'gaussian') throw new Error(`Source "${sourceId}" is a ${s.kind} source, not a Gaussian beam`);
  return traceGaussian(s as GaussianSource, setup.optics, wavelengthNm, lookupFor(setup.glasses), endZ);
}

/** Beam centre (y) and 1/e² radius at each z, null outside the traced beam. Centre as the bench draws it. */
function beamProfile(setup: Setup, sourceId: Id, wavelengthNm: number, zs: number[]) {
  const trace = gaussianTrace(setup, sourceId, wavelengthNm, Math.max(defaultEndZ(setup), ...zs));
  const centre = zs.map((z) => {
    const segment = trace.segments.find((s) => z >= s.zStart && z <= s.zEnd);
    if (!segment) return null;
    const [c0, c1] = [segment.centre[0]!, segment.centre[segment.centre.length - 1]!];
    return c1[0] === c0[0] ? c0[1] : c0[1] + ((z - c0[0]) / (c1[0] - c0[0])) * (c1[1] - c0[1]);
  });
  return { radiusMm: zs.map((z) => radiusAt(trace, z)), centreMm: centre };
}

function gaussian(setup: Setup, sourceId: Id, wavelengthNm: number) {
  const { waists, warnings, m2 } = gaussianTrace(setup, sourceId, wavelengthNm, defaultEndZ(setup));
  return { waists, warnings, m2 };
}

function screenSpots(setup: Setup, sourceId: Id, screenId: Id) {
  const trace = traceSetup(setup).sources.find((s) => s.sourceId === sourceId);
  if (!trace) throw new Error(`No source with id "${sourceId}"`);
  return screenStats(trace, screenId);
}

/** What `plot()` draws: each optic's extent, every ray path, and each Gaussian beam's envelope. */
function drawing(setup: Setup, endZ: number | null) {
  const trace = traceSetup(setup, Math.max(defaultEndZ(setup), endZ ?? -Infinity));
  const optics = setup.optics.map((o) => {
    const [zStart, zEnd] = opticExtent(o);
    const halfHeightMm =
      o.kind === 'lens'
        ? Math.max(...o.prescription.surfaces.map((s) => s.semiDiameterMm))
        : o.kind === 'ideal' || o.kind === 'slm'
          ? o.apertureMm / 2
          : o.kind === 'aperture'
            ? o.diameterMm / 2
            : null;
    const centreMm = o.kind === 'screen' ? 0 : o.decentreMm;
    return { id: o.id, label: o.label, kind: o.kind, zStart, zEnd, halfHeightMm, centreMm };
  });
  const rays = trace.sources.flatMap((s) =>
    s.byWavelength.flatMap(({ wavelengthNm, rays }) =>
      rays.map((r) => ({ sourceId: s.sourceId, wavelengthNm, points: r.points, blockedBy: r.blockedBy })),
    ),
  );
  const step = (trace.endZ - Math.min(...setup.sources.map((s) => s.z), trace.endZ)) / 400;
  const beams = setup.sources.flatMap((s) =>
    s.kind !== 'gaussian'
      ? []
      : s.wavelengthsNm.map((wavelengthNm) => {
          const zs = Array.from({ length: 401 }, (_, i) => s.z + i * step).filter((z) => z <= trace.endZ);
          return { sourceId: s.id, wavelengthNm, zMm: zs, ...beamProfile(setup, s.id, wavelengthNm, zs) };
        }),
  );
  return { optics, rays, beams, endZ: trace.endZ };
}

function planeOf(plane: unknown): Plane {
  if (plane === undefined || plane === 'y' || plane === 'x') return plane ?? 'y';
  throw new Error(`plane must be "x" or "y", not ${JSON.stringify(plane)}`);
}
const inPlane = (setup: Setup, plane: unknown) => projectToPlane(setup, planeOf(plane));

/** Where a Gaussian beam is round (w_x = w_y): crossing points, and stretches where it stays round. */
function roundCall(setup: Setup, sourceId: Id, wavelengthNm: number) {
  const endZ = defaultEndZ(setup);
  const [y, x] = (['y', 'x'] as const).map((plane) => gaussianTrace(projectToPlane(setup, plane), sourceId, wavelengthNm, endZ));
  return roundRegions(y!, x!);
}

// Every call that reads a setup takes a trailing plane ('y' when absent) and runs on that plane's projection.
const calls = {
  /** Validates a setup and returns it as `serialiseSetup` writes it. */
  canonical: (text: string) => serialiseSetup(parseSetup(text)),
  warnings: (setup: Setup, plane?: Plane) => traceSetup(inPlane(setup, plane)).warnings,
  beamProfile: (setup: Setup, sourceId: Id, wavelengthNm: number, zs: number[], plane?: Plane) =>
    beamProfile(inPlane(setup, plane), sourceId, wavelengthNm, zs),
  gaussian: (setup: Setup, sourceId: Id, wavelengthNm: number, plane?: Plane) => gaussian(inPlane(setup, plane), sourceId, wavelengthNm),
  focus: (setup: Setup, sourceId: Id, plane?: Plane) => {
    const s = source(setup, sourceId);
    if (s.kind === 'gaussian') throw new Error(`Source "${sourceId}" is a Gaussian beam: use its waists, not focus`);
    return focusPerWavelength(inPlane(setup, plane), sourceId);
  },
  focusShift: (setup: Setup, sourceId: Id, minNm: number, maxNm: number, steps: number, plane?: Plane) =>
    focusShiftCurve(inPlane(setup, plane), sourceId, minNm, maxNm, steps),
  screenSpots: (setup: Setup, sourceId: Id, screenId: Id, plane?: Plane) => screenSpots(inPlane(setup, plane), sourceId, screenId),
  magnifications: (setup: Setup, sourceId: Id, plane?: Plane) => Object.fromEntries(screenMagnifications(inPlane(setup, plane), sourceId)),
  round: roundCall,
  solve: (setup: Setup, targets: Target[], variables: Variable[]) => {
    for (const t of targets) {
      const plane = (t as { plane?: unknown }).plane;
      if (plane !== undefined && plane !== 'x' && plane !== 'y' && plane !== 'both') {
        throw new Error(`a target's plane must be "x", "y" or "both", not ${JSON.stringify(plane)}`);
      }
    }
    const { setup: solved, ...rest } = solve(setup, targets, variables);
    return { setup: serialiseSetup(solved), ...rest };
  },
  drawing: (setup: Setup, endZ: number | null, plane?: Plane) => drawing(inPlane(setup, plane), endZ),
  wavelengthColour,
};

/**
 * Runs `calls[name]` and returns `{ "ok": result }` or `{ "error": name, "message": … }` as JSON. A first
 * argument that is a string of setup JSON is parsed first, except for `canonical`, which parses it itself.
 */
function call(name: string, argsJson: string): string {
  try {
    const fn = calls[name as keyof typeof calls] as ((...args: unknown[]) => unknown) | undefined;
    if (!fn) throw new Error(`No engine call "${name}"`);
    const args = JSON.parse(argsJson) as unknown[];
    if (name !== 'canonical' && name !== 'wavelengthColour') args[0] = parseSetup(args[0] as string);
    return JSON.stringify({ ok: fn(...args) });
  } catch (e) {
    const error = e instanceof Error ? e : new Error(String(e));
    return JSON.stringify({ error: error.name, message: error.message });
  }
}

(globalThis as { opticsBench?: unknown }).opticsBench = { call };
