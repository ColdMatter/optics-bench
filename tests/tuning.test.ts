import { describe, expect, test } from 'vitest';
import optotune from '../src/data/optotune.json';
import { focusPerWavelength } from '../src/engine/focus';
import { makeGlassLookup, refractiveIndex } from '../src/engine/glass';
import {
  adaptiveCurvature,
  curvatureForPower,
  lensPowerDpt,
  powerRangeDpt,
  tuningWavelengthNm,
  withAdaptiveCurvature,
  type TunableLens,
} from '../src/engine/tuning';
import type { GlassData, LensPrescription, LensTuning, Setup } from '../src/engine/types';
import { buildModel, modelGlass, parseAgf, parseConfigurations, replaceModelGlasses } from '../scripts/lib/optotune';
import { readZar, unlzw } from '../scripts/lib/zar';

const glasses = optotune.glasses as unknown as Record<string, GlassData>;
const lookup = makeGlassLookup(glasses);
const models = optotune.lenses as unknown as { prescription: LensPrescription; tuning: LensTuning }[];
const lens = (part: string, over: Partial<TunableLens> = {}): TunableLens => {
  const model = models.find((m) => m.prescription.partNumber === part);
  if (!model) throw new Error(`${part} is not bundled`);
  return { kind: 'lens', id: 't', label: 'T', z: 100, decentreMm: 0, tiltDeg: 0, flipped: false, ...model, ...over };
};

describe('bundled Optotune models', () => {
  test('quote power at the Zemax primary wavelength, 530 nm', () => expect(tuningWavelengthNm(lens('EL-16-40-TC-5D'))).toBe(530));

  test('EL-16-40-TC-5D spans the datasheet range, -2 to +3 dpt', () => {
    const [lo, hi] = powerRangeDpt(lens('EL-16-40-TC-5D'), 530, lookup);
    expect(lo).toBeCloseTo(-2, 1);
    expect(hi).toBeCloseTo(3, 1);
  });

  test('EL-16-40-TC-20D spans about -10 to +10 dpt', () => {
    const [lo, hi] = powerRangeDpt(lens('EL-16-40-TC-20D'), 530, lookup);
    expect(lo).toBeGreaterThan(-10.5);
    expect(lo).toBeLessThan(-9.5);
    expect(hi).toBeGreaterThan(9.5);
    expect(hi).toBeLessThan(10.5);
  });

  test.each([
    ['EL-3-10', -30, 30],
    ['EL-3.1-10.8', -10, 10],
  ])('%s spans the range its Zemax configurations are labelled with (%f to %f dpt)', (part, lo, hi) => {
    const l = lens(part);
    const [a, b] = powerRangeDpt(l, tuningWavelengthNm(l), lookup);
    expect(a).toBeCloseTo(lo, 1);
    expect(b).toBeCloseTo(hi, 1);
  });

  test('ML-20-37 spans the 36 dpt of its name, unevenly as in its Zemax model', () => {
    const l = lens('ML-20-37');
    const [a, b] = powerRangeDpt(l, tuningWavelengthNm(l), lookup);
    expect(b - a).toBeGreaterThan(34);
    expect(b - a).toBeLessThan(37);
  });

  test('the EL-3-10 membrane keeps both faces at the same curvature', () => {
    const l = lens('EL-3-10');
    expect(l.tuning.linked).toEqual([{ surface: l.tuning.surface + 1, scale: 1 }]);
    const tuned = withAdaptiveCurvature(l, 0.05);
    expect(tuned.prescription.surfaces[l.tuning.surface + 1]!.curvature).toBe(0.05);
  });

  test('every glass the models use is bundled with them', () => {
    const all = makeGlassLookup(glasses);
    for (const m of models) for (const s of m.prescription.surfaces) if (s.glassAfter) expect(all(s.glassAfter), `${m.prescription.partNumber} ${s.glassAfter}`).toBeDefined();
  });

  test('start flat, so with no power', () => {
    for (const m of models) expect(lensPowerDpt(lens(m.prescription.partNumber), 530, lookup)).toBeCloseTo(0, 12);
  });

  test('only the adaptive surface is curved, so the power is (n − 1)·c of the liquid', () => {
    const l = withAdaptiveCurvature(lens('EL-16-40-TC-5D'), 0.008);
    const liquid = l.prescription.surfaces[l.tuning.surface]!.glassAfter!;
    const n = refractiveIndex(glasses[liquid]!, 530);
    expect(lensPowerDpt(l, 530, lookup)).toBeCloseTo((n - 1) * 0.008 * 1000, 9);
  });

  test('a traced collimated beam focuses one focal length after the membrane, plus the plate shift', () => {
    const tuned = withAdaptiveCurvature(lens('EL-16-40-TC-5D'), curvatureForPower(lens('EL-16-40-TC-5D'), 2, 530, lookup));
    const setup: Setup = {
      version: 1,
      sources: [{ kind: 'collimated', id: 's', label: 'S', z: 0, y: 0, wavelengthsNm: [530], widthMm: 2, angleDeg: 0, rayCount: 11 }],
      optics: [tuned],
      glasses,
    };
    const [focus] = focusPerWavelength(setup, 's');
    const p = tuned.prescription.surfaces;
    const membraneZ = tuned.z + p.slice(0, tuned.tuning.surface).reduce((sum, s) => sum + s.thicknessToNextMm, 0);
    expect(focus!.paraxialZ! - membraneZ).toBeGreaterThan(500);
    expect(focus!.paraxialZ! - membraneZ).toBeLessThan(502);
  });
});

describe('curvatureForPower', () => {
  const base = lens('EL-16-40-TC-5D');
  test.each([-2, -0.5, 0, 1.25, 2.9])('gives %f dpt back', (target) => {
    const c = curvatureForPower(base, target, 530, lookup);
    expect(lensPowerDpt(withAdaptiveCurvature(base, c), 530, lookup)).toBeCloseTo(target, 9);
  });
  test('clamps to the curvature range', () => {
    expect(curvatureForPower(base, 50, 530, lookup)).toBe(base.tuning.curvatureRange[1]);
    expect(curvatureForPower(base, -50, 530, lookup)).toBe(base.tuning.curvatureRange[0]);
  });
  test('is the same for a flipped lens', () => {
    const flipped = { ...base, flipped: true };
    const c = curvatureForPower(flipped, 1.5, 530, lookup);
    expect(lensPowerDpt(withAdaptiveCurvature(flipped, c), 530, lookup)).toBeCloseTo(1.5, 9);
  });
  test('withAdaptiveCurvature leaves the input untouched', () => {
    const before = adaptiveCurvature(base);
    const after = withAdaptiveCurvature(base, 0.005);
    expect(adaptiveCurvature(base)).toBe(before);
    expect(adaptiveCurvature(after)).toBe(0.005);
  });
  test('NaN power when a glass is unknown', () => expect(lensPowerDpt(base, 530, makeGlassLookup())).toBeNaN());
});

describe('Optotune import (scripts/build-optotune.ts)', () => {
  const agf = [
    'NM D263T 1 0 1.523097 54.448933 0 0 0',
    'CD 4.928930070E+000 -1.719920690E+000 -1.584196840E+000 4.708487510E-001 -6.767284240E-002 3.800825980E-003 0 0 0 0',
    'LD 4.35800000E-001 6.56300000E-001',
    'NM LIQ 2 0 1.3 100 0 0 0',
    'CD 0.5 0.01 0 0 0 0 0 0 0 0',
    'LD 0.4 0.9',
    'NM SKIPPED 3 0 1.5 50 0 0 0',
    'CD 1 1 1 1 1 1',
    'LD 0.4 0.9',
  ].join('\r\n');

  test('Schott and Sellmeier 1 glasses match the catalogue nd', () => {
    const g = parseAgf(agf);
    expect(refractiveIndex(g.D263T!, 587.56)).toBeCloseTo(1.523097, 5);
    expect(refractiveIndex(g.LIQ!, 587.56)).toBeCloseTo(Math.sqrt(1 + (0.5 * 0.58756 ** 2) / (0.58756 ** 2 - 0.01)), 12);
    expect(g.SKIPPED).toBeUndefined();
  });

  const zmx = [
    'MODE SEQ',
    'UNIT MM X W X CM MR CPMM',
    'WAVM 1 0.53 1',
    'PWAV 1',
    'SURF 0',
    '  DISZ INFINITY',
    'SURF 1',
    '  DISZ 2',
    'SURF 2',
    '  DISZ 0.5',
    '  GLAS D263T 0 0 1.5168 64.17',
    '  DIAM 10 1 0 0 1 ""',
    'SURF 3',
    '  DISZ 4',
    '  DIAM 10 1 0 0 1 ""',
    'SURF 4',
    '  COMM Adaptive surface',
    '  CURV -0.01 0 0 0 0 ""',
    '  DISZ 2',
    '  GLAS LIQ 0 0 1.3 100',
    '  DIAM 8 1 0 0 1 ""',
    'SURF 5',
    '  DISZ 10',
    '  DIAM 10 1 0 0 1 ""',
    'SURF 6',
    'MNUM 3 1',
    'MOFF   0   1 "Min EL-E-4" 0 0 0 1 1 0 0.0 "" 0',
    'MOFF   0   2 "No current" 0 0 0 1 1 0 0.0 "" 0',
    'MOFF   0   3 "Max EL-E-4" 0 0 0 1 1 0 0.0 "" 0',
    'CRVT   4   1 -0.01 0 0 0 1 1 1 0 0 "" 0',
    'CRVT   4   2 0.002 0 0 0 1 1 1 0 0 "" 0',
    'CRVT   4   3 0.012 0 0 0 1 1 1 0 0 "" 0',
  ].join('\n');

  test('finds the adaptive surface and its configurations', () => {
    const { adaptive, firstGlassSurface, byConfig } = parseConfigurations(zmx);
    expect(adaptive).toBe(4);
    expect(firstGlassSurface).toBe(2);
    expect([...byConfig.values()]).toEqual([-0.01, 0.002, 0.012]);
  });

  test('the nominal range comes from the named EL-E-4 configurations, and the lens starts flat', () => {
    const { prescription, tuning } = buildModel({ partNumber: 'X-1', zmx: '' }, zmx);
    expect(tuning).toEqual({ surface: 2, curvatureRange: [-0.01, 0.012] });
    expect(prescription.surfaces[2]!.curvature).toBe(0);
    expect(prescription.partNumber).toBe('X-1');
    expect(prescription.vendor).toBe('Optotune');
    expect(prescription.designWavelengthNm).toBe(530);
  });

  test('without named configurations the range is the extremes', () => {
    const unnamed = zmx.replace(/MOFF[^\n]*\n/g, '');
    expect(buildModel({ partNumber: 'X-2', zmx: '' }, unnamed).tuning.curvatureRange).toEqual([-0.01, 0.012]);
  });
});

describe('model glasses', () => {
  test('reproduce nd and the Abbe number', () => {
    const g = modelGlass('M', 1.5229, 58.5);
    const n = (um: number) => refractiveIndex(g, um * 1000);
    expect(n(0.5875618)).toBeCloseTo(1.5229, 9);
    expect((n(0.5875618) - 1) / (n(0.4861327) - n(0.6562725))).toBeCloseTo(58.5, 6);
  });
  test('replace ___BLANK lines with named glasses', () => {
    const lines = ['SURF 3', '  GLAS ___BLANK 1 0 1.41 4.99E+1 0 0 0 0 0 0 ', '  DIAM 1 1 0 0 1 ""'];
    const { text, glasses: found } = replaceModelGlasses(lines.join('\r\n'));
    expect(text).toBe(['SURF 3', '  GLAS MODEL_1.41000_49.90', '  DIAM 1 1 0 0 1 ""'].join('\r\n'));
    expect(Object.keys(found)).toEqual(['MODEL_1.41000_49.90']);
  });
});

describe('membrane pickups become linked surfaces', () => {
  const zmx = [
    'MODE SEQ',
    'SURF 0',
    '  DISZ INFINITY',
    'SURF 1',
    '  DISZ 1',
    '  GLAS LIQ 0 0 1.3 100',
    '  DIAM 2 1 0 0 1 ""',
    'SURF 2',
    '  CURV 0.0 0 0 0 0 ""',
    '  DISZ 0.02',
    '  GLAS MEM 0 0 1.41 50',
    '  DIAM 2 1 0 0 1 ""',
    'SURF 3',
    '  CURV 0.0 4 2.0 1 0 ""',
    '  DISZ 1',
    '  DIAM 2 1 0 0 1 ""',
    'SURF 4',
    'CRVT   2   1 -0.1 1 0 0 1 1 1 0 0',
    'CRVT   2   2 0.1 1 0 0 1 1 1 0 0',
  ].join('\n');
  test('the back face follows the adaptive one', () => {
    const { tuning } = buildModel({ partNumber: 'M-1', zmx: '' }, zmx);
    expect(tuning).toEqual({ surface: 1, curvatureRange: [-0.1, 0.1], linked: [{ surface: 2, scale: 1 }] });
  });
});

describe('Zemax archives (scripts/lib/zar.ts)', () => {
  // The archive's LZW: MSB-first codes, 9 bits growing to 16 as the dictionary fills, no clear code.
  function lzw(input: Uint8Array): Uint8Array {
    const dict = new Map<string, number>();
    for (let i = 0; i < 256; i++) dict.set(String.fromCharCode(i), i);
    let free = 256;
    let bits = 9;
    const out: number[] = [];
    let acc = 0;
    let nAcc = 0;
    const write = (code: number) => {
      for (let i = bits - 1; i >= 0; i--) {
        acc = (acc << 1) | ((code >> i) & 1);
        if (++nAcc === 8) {
          out.push(acc);
          acc = 0;
          nAcc = 0;
        }
      }
    };
    let w = '';
    let pendingGrowth = false;
    for (const byte of input) {
      const c = String.fromCharCode(byte);
      if (dict.has(w + c)) {
        w += c;
        continue;
      }
      write(dict.get(w)!);
      if (pendingGrowth) {
        bits++;
        pendingGrowth = false;
      }
      if (free < 1 << 16) dict.set(w + c, free++);
      if (free >= 1 << bits && bits < 16) pendingGrowth = true;
      w = c;
    }
    if (w) write(dict.get(w)!);
    if (nAcc) out.push(acc << (8 - nAcc));
    return new Uint8Array(out);
  }
  const text = new TextEncoder().encode('VERS 1\r\nMODE SEQ\r\n'.repeat(400) + 'ABABABABABABABAB'.repeat(300));

  test('LZW round trip, through code-width growth', () => {
    const packed = lzw(text);
    expect(packed.length).toBeLessThan(text.length / 4);
    // Compare as plain arrays: jsdom's TextEncoder returns a Uint8Array from another realm.
    expect(Array.from(unlzw(packed, text.length))).toEqual(Array.from(text));
  });

  test('entries are read in order, compressed ones expanded and renamed', () => {
    const entry = (name: string, data: Uint8Array, unpacked: number) => {
      const header = new Uint8Array(0x288);
      const view = new DataView(header.buffer);
      view.setUint32(0, 0x3ed, true);
      view.setBigUint64(0x10, BigInt(data.length), true);
      view.setBigUint64(0x18, BigInt(unpacked), true);
      for (let i = 0; i < name.length; i++) view.setUint16(0x30 + 2 * i, name.charCodeAt(i), true);
      return [header, data];
    };
    const raw = new TextEncoder().encode('plain');
    const parts = [...entry('lens.zmx.LZW', lzw(text), text.length), ...entry('notes.txt', raw, raw.length)];
    const archive = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
      archive.set(p, at);
      at += p.length;
    }
    const entries = readZar(archive);
    expect(entries.map((e) => e.name)).toEqual(['lens.zmx', 'notes.txt']);
    expect(Array.from(entries[0]!.data)).toEqual(Array.from(text));
    expect(new TextDecoder().decode(entries[1]!.data)).toBe('plain');
  });

  test('a wrong recorded size is an error', () => expect(() => unlzw(lzw(text), text.length + 1)).toThrow(/expected/));
});
