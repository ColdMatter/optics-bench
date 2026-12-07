import { describe, expect, test } from 'vitest';
import gaussianExample from '../examples/basics/03-gaussian-beam-and-m2.json?raw';
import { traceGaussian } from '../src/engine/gaussian';
import { focusPerWavelength } from '../src/engine/focus';
import { makeGlassLookup, refractiveIndex } from '../src/engine/glass';
import { parseSetup } from '../src/engine/io';
import { flipPrescription } from '../src/engine/lens';
import { hasPower } from '../src/engine/optic';
import {
  curvedPlane,
  isLinked,
  planesIdentical,
  planeValue,
  projectToPlane,
  relink,
  unlink,
  withPlaneValue,
} from '../src/engine/planes';
import type {
  CatalogueLens,
  GaussianSource,
  IdealLens,
  LensPrescription,
  Optic,
  PointSource,
  Setup,
  Slm,
  Source,
} from '../src/engine/types';

const setupOf = (sources: Source[], optics: Optic[]): Setup => ({ version: 1, sources, optics, glasses: {} });
const gaussian = (over: Partial<GaussianSource> = {}): GaussianSource => ({
  kind: 'gaussian', id: 'g', label: 'G', z: 0, y: 0, wavelengthsNm: [780], angleDeg: 0,
  waistRadiusMm: 1, waistZ: 0, m2: 1, ...over,
});
const point = (over: Partial<PointSource> = {}): PointSource => ({
  kind: 'point', id: 'p', label: 'P', z: 0, y: 0, wavelengthsNm: [780], coneHalfAngleDeg: 1, rayCount: 5, ...over,
});
const ideal = (over: Partial<IdealLens> = {}): IdealLens => ({
  kind: 'ideal', id: 'i', label: 'I', z: 100, decentreMm: 0, tiltDeg: 0, focalLengthMm: 100, apertureMm: 25, ...over,
});
const cylinder: LensPrescription = {
  partNumber: 'LJ-test', vendor: 'Thorlabs', source: 'zmx', sourceRef: '', cylindrical: true,
  surfaces: [
    { curvature: 0.0762195, conic: 0, asphere: [], semiDiameterMm: 9, semiDiameterXMm: 8, thicknessToNextMm: 4.72, glassAfter: 'N-BK7' },
    { curvature: 0, conic: 0, asphere: [], semiDiameterMm: 9, semiDiameterXMm: 8, thicknessToNextMm: 0, glassAfter: null },
  ],
};
const lens = (over: Partial<CatalogueLens> = {}): CatalogueLens => ({
  kind: 'lens', id: 'L', label: 'L', z: 50, decentreMm: 0, tiltDeg: 0, prescription: cylinder, flipped: false, ...over,
});
const lensIn = (s: Setup) => s.optics[0] as CatalogueLens;
const deepFreeze = <T>(o: T): T => {
  if (o && typeof o === 'object') {
    Object.values(o).forEach(deepFreeze);
    Object.freeze(o);
  }
  return o;
};

describe('symmetric setup', () => {
  const s = parseSetup(gaussianExample);
  test('projects to itself, and x is the same object as y', () => {
    expect(projectToPlane(s, 'y')).toBe(s);
    expect(projectToPlane(s, 'x')).toBe(projectToPlane(s, 'y'));
    expect(planesIdentical(s)).toBe(true);
  });
});

describe('old file is on axis and unsteered in x', () => {
  test('a raised, angled source', () => {
    const s = setupOf([gaussian({ y: 2, angleDeg: 1 })], []);
    const x = projectToPlane(s, 'x').sources[0] as GaussianSource;
    expect([x.y, x.angleDeg]).toEqual([0, 0]);
    expect(planesIdentical(s)).toBe(false);
  });
  test('a decentred, tilted lens', () => {
    const s = setupOf([], [ideal({ decentreMm: 1.5, tiltDeg: 2 })]);
    const x = projectToPlane(s, 'x').optics[0] as IdealLens;
    expect([x.decentreMm, x.tiltDeg]).toEqual([0, 0]);
    expect(planesIdentical(s)).toBe(false);
  });
  test('an SLM keeps only its lens terms in x', () => {
    const slm: Slm = {
      kind: 'slm', id: 's', label: 'S', z: 10, decentreMm: 0, tiltDeg: 0, apertureMm: 15, pixelPitchUm: 12.5, designWavelengthNm: 780,
      phase: [
        { kind: 'fresnel', focalLengthMm: 300 },
        { kind: 'blaze', angleDeg: 0.5 },
        { kind: 'polynomial', coefficientsRad: [1, 2, 3, 4] },
        { kind: 'table', yMm: [-1, 1], phaseRad: [0, 1] },
      ],
    };
    const s = setupOf([], [slm]);
    expect((projectToPlane(s, 'x').optics[0] as Slm).phase).toEqual([
      { kind: 'fresnel', focalLengthMm: 300 },
      { kind: 'polynomial', coefficientsRad: [0, 2, 0, 4] },
    ]);
    expect(planesIdentical(s)).toBe(false);
  });
});

describe('linked sizes follow y, unlinked take x', () => {
  test('an unlinked waist', () => {
    const s = setupOf([gaussian({ xPlane: { waistRadiusMm: 0.3 } })], []);
    expect((projectToPlane(s, 'x').sources[0] as GaussianSource).waistRadiusMm).toBe(0.3);
    const y = projectToPlane(s, 'y').sources[0] as GaussianSource;
    expect(y.waistRadiusMm).toBe(1);
    expect(y.xPlane).toBeUndefined();
  });
  test('an ideal lens with no power in x', () => {
    const s = setupOf([gaussian({ z: -50 })], [ideal({ xPlane: { focalLengthMm: Infinity } })]);
    const x = projectToPlane(s, 'x');
    const optic = x.optics[0] as IdealLens;
    expect(optic.focalLengthMm).toBe(Infinity);
    expect(hasPower(optic)).toBe(false);
    expect(hasPower(projectToPlane(s, 'y').optics[0]!)).toBe(true);
    const t = traceGaussian(x.sources[0] as GaussianSource, x.optics, 780, makeGlassLookup(), 400);
    expect(t.waists.map((w) => w.afterOpticId)).toEqual([null]);
  });
});

describe('cylindrical lens', () => {
  test('curved in y and flat in x at rotation 0', () => {
    const s = setupOf([point()], [lens()]);
    const y = lensIn(projectToPlane(s, 'y')).prescription;
    const x = lensIn(projectToPlane(s, 'x')).prescription;
    expect(y.surfaces[0]!.curvature).toBe(0.0762195);
    expect(y.surfaces.map((t) => t.semiDiameterMm)).toEqual([9, 9]);
    expect(x.surfaces.map((t) => [t.curvature, t.conic, t.asphere.length])).toEqual([[0, 0, 0], [0, 0, 0]]);
    expect(x.surfaces.map((t) => t.semiDiameterMm)).toEqual([8, 8]);
    for (const p of [x, y]) {
      expect(p.cylindrical).toBeUndefined();
      expect(p.surfaces.some((t) => 'semiDiameterXMm' in t)).toBe(false);
    }
    expect(curvedPlane(lens())).toBe('y');
  });
  test('rotated 90° swaps the planes and the half-widths', () => {
    const s = setupOf([point()], [lens({ rotationDeg: 90 })]);
    const x = lensIn(projectToPlane(s, 'x'));
    const y = lensIn(projectToPlane(s, 'y'));
    expect(x.prescription.surfaces[0]!.curvature).toBe(0.0762195);
    expect(x.prescription.surfaces[0]!.semiDiameterMm).toBe(9);
    expect(y.prescription.surfaces[0]!.curvature).toBe(0);
    expect(y.prescription.surfaces[0]!.semiDiameterMm).toBe(8);
    expect(x.rotationDeg).toBeUndefined();
    expect(curvedPlane(lens({ rotationDeg: 90 }))).toBe('x');
  });
  test('flipped and rotated: x is the flipped curved lens, y a plate', () => {
    const rotated = lensIn(projectToPlane(setupOf([point()], [lens({ flipped: true, rotationDeg: 90 })]), 'x'));
    const plain = lensIn(projectToPlane(setupOf([point()], [lens({ flipped: true })]), 'y'));
    expect(rotated.flipped).toBe(true);
    expect(flipPrescription(rotated.prescription).surfaces.map((t) => t.curvature)).toEqual(
      flipPrescription(plain.prescription).surfaces.map((t) => t.curvature),
    );
    expect(rotated.prescription.surfaces.map((t) => t.semiDiameterMm)).toEqual([9, 9]);
    const plate = lensIn(projectToPlane(setupOf([point()], [lens({ flipped: true, rotationDeg: 90 })]), 'y'));
    expect(plate.prescription.surfaces.every((t) => t.curvature === 0)).toBe(true);
  });
  test('a spherical lens has no curved plane', () => {
    const { cylindrical: _, ...spherical } = cylinder;
    expect(curvedPlane(lens({ prescription: spherical }))).toBeNull();
  });
  test('projected prescriptions are reused across setups', () => {
    const a = lensIn(projectToPlane(setupOf([point()], [lens()]), 'x')).prescription;
    const b = lensIn(projectToPlane(setupOf([point({ y: 1 })], [lens({ z: 70 })]), 'x')).prescription;
    expect(a).toBe(b);
  });
});

describe('link helpers', () => {
  const g = deepFreeze(gaussian());
  test('unlink copies y into x', () => {
    const u = unlink(g, 'waistRadiusMm');
    expect(u.xPlane).toEqual({ waistRadiusMm: 1 });
    expect(isLinked(u, 'waistRadiusMm')).toBe(false);
    expect(isLinked(g, 'waistRadiusMm')).toBe(true);
  });
  test('setting x on a linked field unlinks it', () => {
    const u = withPlaneValue(g, 'waistRadiusMm', 'x', 0.2);
    expect(u.waistRadiusMm).toBe(1);
    expect(planeValue(u, 'waistRadiusMm', 'x')).toBe(0.2);
  });
  test('setting y on a linked field keeps it linked', () => {
    const u = withPlaneValue(g, 'waistRadiusMm', 'y', 2);
    expect(u.waistRadiusMm).toBe(2);
    expect(isLinked(u, 'waistRadiusMm')).toBe(true);
    expect(planeValue(u, 'waistRadiusMm', 'x')).toBe(2);
  });
  test('relink drops x, which then takes y', () => {
    const r = relink(withPlaneValue(g, 'waistRadiusMm', 'x', 0.2), 'waistRadiusMm');
    expect(r.xPlane?.waistRadiusMm).toBeUndefined();
    expect(planeValue(r, 'waistRadiusMm', 'x')).toBe(1);
  });
  test('positions default to 0 in x and are set independently', () => {
    const raised = deepFreeze(gaussian({ y: 2 }));
    expect(planeValue(raised, 'y', 'x')).toBe(0);
    const moved = withPlaneValue(raised, 'y', 'x', 0.5);
    expect([moved.y, planeValue(moved, 'y', 'x')]).toEqual([2, 0.5]);
  });
});

test('a cylinder in its flat plane shifts the focus as a plate does, t(1 − 1/n)', () => {
  // A point 200 mm before an f = 100 ideal lens images at 400; the cylinder sits in the converging beam.
  const src = point({ coneHalfAngleDeg: 1, wavelengthsNm: [780] });
  const focusIn = (optics: Optic[], plane: 'x' | 'y') => focusPerWavelength(projectToPlane(setupOf([src], optics), plane), src.id)[0]!.paraxialZ!;
  const bare = focusIn([ideal({ z: 200 })], 'x');
  const shifted = focusIn([ideal({ z: 200 }), lens({ z: 300 })], 'x');
  const t = cylinder.surfaces.reduce((sum, s) => sum + s.thicknessToNextMm, 0);
  const n = refractiveIndex(makeGlassLookup()(cylinder.surfaces[0]!.glassAfter!)!, 780);
  expect(shifted - bare).toBeCloseTo(t * (1 - 1 / n), 6);
  expect(Math.abs(focusIn([ideal({ z: 200 }), lens({ z: 300 })], 'y') - bare)).toBeGreaterThan(10);
});
