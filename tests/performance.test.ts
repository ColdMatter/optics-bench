import { expect, test } from 'vitest';
import { projectToPlane } from '../src/engine/planes';
import { traceSetup } from '../src/engine/trace';
import type { Optic, PrescriptionSurface, Setup, Source } from '../src/engine/types';

const surf = (curvature: number, thicknessToNextMm: number, glassAfter: string | null): PrescriptionSurface => ({
  curvature, conic: 0, asphere: [], semiDiameterMm: 20, thicknessToNextMm, glassAfter,
});
const achromat = {
  partNumber: 't', vendor: 't', source: 'drawing' as const, sourceRef: 't',
  surfaces: [surf(1 / 30, 6, 'N-BK7'), surf(-1 / 25, 2, 'N-SF5'), surf(-1 / 80, 0, null)],
};

const benchmark = (xDecentreMm?: number): Setup => {
  const optics: Optic[] = Array.from({ length: 6 }, (_, i) => ({
    kind: 'lens', id: `l${i}`, label: `L${i}`, z: i * 40, decentreMm: 0, tiltDeg: 0, flipped: i % 2 === 1, prescription: achromat,
    ...(xDecentreMm === undefined ? {} : { xPlane: { decentreMm: xDecentreMm } }),
  }));
  const sources: Source[] = [0, 1, 2].map((i) => ({
    kind: 'point', id: `s${i}`, label: `S${i}`, z: -50, y: i - 1, wavelengthsNm: [650, 780, 1064], coneHalfAngleDeg: 1, rayCount: 31,
  }));
  return { version: 1, sources, optics, glasses: {} };
};

/** The median of 20 timed runs of `run`, after one warm-up. */
function medianMs(run: (i: number) => void): number {
  run(-1);
  const times: number[] = [];
  for (let i = 0; i < 20; i++) {
    const t0 = performance.now();
    run(i);
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  return times[10]!;
}

test('trace performance', () => {
  const s = benchmark();
  expect(medianMs(() => traceSetup(s))).toBeLessThan(8);
});

test('trace performance, both planes', () => {
  // Fresh setups, so the projection memo doesn't hide the projecting.
  const setups = Array.from({ length: 21 }, () => benchmark(0.1));
  expect(medianMs((i) => {
    const s = setups[i + 1]!;
    traceSetup(projectToPlane(s, 'y'));
    traceSetup(projectToPlane(s, 'x'));
  })).toBeLessThan(8);
});
