import { describe, expect, test } from 'vitest';
import { emptyLensFile, forSharedCatalogue, parseLensFile, serialiseLensFile, withLens } from '../src/engine/lensLibrary';
import type { LensPrescription } from '../src/engine/types';

const prescription = (cylindrical: boolean): LensPrescription => ({
  partNumber: cylindrical ? 'LJ-test' : 'LA-test', vendor: 'Acme', source: 'zmx', sourceRef: 'x.zmx',
  ...(cylindrical ? { cylindrical: true as const } : {}),
  surfaces: [
    { curvature: 0.05, conic: 0, asphere: [], semiDiameterMm: 9, ...(cylindrical ? { semiDiameterXMm: 8 } : {}), thicknessToNextMm: 4, glassAfter: 'N-BK7' },
    { curvature: 0, conic: 0, asphere: [], semiDiameterMm: 9, thicknessToNextMm: 0, glassAfter: null },
  ],
});

describe('local catalogue version', () => {
  test('a file with a cylindrical lens is version 2, otherwise 1, and both read', () => {
    const spherical = withLens(emptyLensFile(), { prescription: prescription(false), substitutions: {} });
    const both = withLens(spherical, { prescription: prescription(true), substitutions: {} });
    expect(JSON.parse(serialiseLensFile(spherical)).version).toBe(1);
    expect(JSON.parse(serialiseLensFile(both)).version).toBe(2);
    expect(parseLensFile(serialiseLensFile(both)).lenses.map((l) => l.prescription)).toEqual([prescription(false), prescription(true)]);
  });

  test('a rectangular spherical lens is version 2, so an older build cannot drop its x width', () => {
    const p = prescription(false);
    const rectangular = { ...p, surfaces: p.surfaces.map((s) => ({ ...s, semiDiameterXMm: 6 })) };
    expect(JSON.parse(serialiseLensFile(withLens(emptyLensFile(), { prescription: rectangular, substitutions: {} }))).version).toBe(2);
  });

  test('version 3 is from a newer app', () => {
    expect(() => parseLensFile(JSON.stringify({ version: 3, lenses: [] }))).toThrow('made by a newer version of the app');
  });

  test('forSharedCatalogue keeps a cylindrical lens shape', () => {
    const shared = forSharedCatalogue({ prescription: prescription(true), substitutions: {} }, (g) => g);
    expect('prescription' in shared && shared.prescription.cylindrical).toBe(true);
    expect('prescription' in shared && shared.prescription.surfaces[0]!.semiDiameterXMm).toBe(8);
  });
});
