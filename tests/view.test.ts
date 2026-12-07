import { describe, expect, test } from 'vitest';
import { hitTest, hoverLines, pick } from '../src/ui/bench/interact';
import { envelopeEdges, measurementMarks } from '../src/ui/bench/draw';
import { traceGaussians } from '../src/engine/gaussian';
import { fitAll, fitAllPlanes, fitSplit, pan, toScreen, toWorld, zoomAbout, type View } from '../src/ui/bench/view';
import { radiusAt } from '../src/engine/gaussian';
import { catalogue } from '../src/ui/elements';
import { readViewMode, saveViewMode, stripAt, stripsFor, VIEW_MODE_KEY, withView } from '../src/ui/bench/layout';
import { projectToPlane } from '../src/engine/planes';
import { traceSetup } from '../src/engine/trace';
import type { Setup } from '../src/engine/types';

const view: View = { zMin: -50, zMax: 350, yMin: -10, yMax: 15, widthPx: 800, heightPx: 400 };

describe('bench view', () => {
  test.each(['both', 'y'] as const)('zoom keeps the cursor point fixed (%s)', (axis) => {
    const [px, py] = [230, 117];
    const before = toWorld(view, px, py);
    for (const factor of [1.7, 0.4]) {
      const after = toWorld(zoomAbout(view, px, py, factor, axis), px, py);
      expect(after[0]).toBeCloseTo(before[0], 9);
      expect(after[1]).toBeCloseTo(before[1], 9);
    }
  });

  test('zoom by a factor above 1 magnifies', () => {
    const zoomed = zoomAbout(view, 400, 200, 2, 'both');
    expect(zoomed.zMax - zoomed.zMin).toBeCloseTo((view.zMax - view.zMin) / 2, 9);
    expect(zoomed.yMax - zoomed.yMin).toBeCloseTo((view.yMax - view.yMin) / 2, 9);
  });

  test('y-only zoom leaves z range', () => {
    const zoomed = zoomAbout(view, 230, 117, 3, 'y');
    expect(zoomed.zMin).toBe(view.zMin);
    expect(zoomed.zMax).toBe(view.zMax);
    expect(zoomed.yMax - zoomed.yMin).toBeCloseTo((view.yMax - view.yMin) / 3, 9);
  });

  test('round trip', () => {
    for (const [z, y] of [
      [0, 0],
      [123.4, -7.25],
      [-50, 15],
    ] as const) {
      const [px, py] = toScreen(view, z, y);
      const [z2, y2] = toWorld(view, px, py);
      expect(z2).toBeCloseTo(z, 9);
      expect(y2).toBeCloseTo(y, 9);
    }
  });

  test('screen y grows downwards while world y grows upwards', () => {
    expect(toScreen(view, 0, 15)[1]).toBe(0);
    expect(toScreen(view, 0, -10)[1]).toBe(400);
  });

  test('pan moves the world with the pointer', () => {
    const moved = pan(view, 40, -20);
    const [z, y] = toWorld(view, 100, 100);
    const [px, py] = toScreen(moved, z, y);
    expect(px).toBeCloseTo(140, 9);
    expect(py).toBeCloseTo(80, 9);
  });
});

const achromat = catalogue.find((p) => p.partNumber === 'AC254-100-B')!;
const setup: Setup = {
  version: 1,
  sources: [{ kind: 'point', id: 's', label: 'S1', z: 0, y: 0, wavelengthsNm: [780], coneHalfAngleDeg: 'fill', rayCount: 11 }],
  optics: [
    { kind: 'lens', id: 'lens', label: 'L1', z: 97, decentreMm: 0, tiltDeg: 0, prescription: achromat, flipped: true },
    { kind: 'screen', id: 'scr', label: 'Screen', z: 300 },
  ],
  glasses: {},
};

describe('fitAll', () => {
  test('covers every element, the trace end and the apertures', () => {
    const trace = traceSetup(setup);
    const v = fitAll(setup, trace, 800, 400);
    expect(v.widthPx).toBe(800);
    expect(v.heightPx).toBe(400);
    expect(v.zMin).toBeLessThan(0);
    expect(v.zMax).toBeGreaterThan(Math.max(300, trace.endZ));
    expect(v.yMax).toBeGreaterThan(12.7);
    expect(v.yMin).toBeLessThan(-12.7);
  });

  test('an empty setup still gives a usable view', () => {
    const empty: Setup = { version: 1, sources: [], optics: [], glasses: {} };
    const v = fitAll(empty, traceSetup(empty), 800, 400);
    expect(v.zMax).toBeGreaterThan(v.zMin);
    expect(v.yMax).toBeGreaterThan(v.yMin);
  });
});

describe('hitTest', () => {
  const v: View = { zMin: 50, zMax: 150, yMin: -20, yMax: 20, widthPx: 1000, heightPx: 400 };

  test('a click within 6 px of a lens outline returns its id', () => {
    // flipped AC254-100-B: its flat face is the first vertex
    const [px, py] = toScreen(v, 97, 0);
    expect(hitTest(v, setup, px - 5, py)).toBe('lens');
    expect(hitTest(v, setup, px + 3, py + 50)).toBe('lens');
  });

  test('empty space returns null', () => {
    expect(hitTest(v, setup, 100, 30)).toBeNull();
    const [px] = toScreen(v, 97, 0);
    expect(hitTest(v, setup, px - 12, toScreen(v, 0, 0)[1])).toBeNull();
  });

  test('sources and screens are hit near their markers', () => {
    const wide: View = { zMin: -20, zMax: 320, yMin: -20, yMax: 20, widthPx: 1000, heightPx: 400 };
    const [sx, sy] = toScreen(wide, 0, 0);
    expect(hitTest(wide, setup, sx + 3, sy - 2)).toBe('s');
    const [scrX] = toScreen(wide, 300, 0);
    expect(hitTest(wide, setup, scrX + 4, 30)).toBe('scr');
  });
});

describe('measurement arrows', () => {
  const wide: View = { zMin: -20, zMax: 320, yMin: -20, yMax: 20, widthPx: 1000, heightPx: 400 };
  const measured: Setup = {
    ...setup,
    measurements: [
      { id: 'm1', a: 's', b: 'lens' },
      { id: 'm2', a: 'lens', b: 'scr' },
      { id: 'm3', a: 'scr', b: 's' },
    ],
  };
  const byId = (s: Setup) => new Map(measurementMarks(wide, s).map((m) => [m.measurement.id, m]));

  test('label |Δz| between the elements, from their z values', () => {
    const marks = byId(measured);
    expect([...marks.values()].map((m) => [m.measurement.id, m.text])).toEqual([
      ['m1', '97 mm'],
      ['m3', '300 mm'],
      ['m2', '203 mm'],
    ]);
    expect(marks.get('m1')!.x1).toBeCloseTo(toScreen(wide, 0, 0)[0], 9);
    expect(marks.get('m1')!.x2).toBeCloseTo(toScreen(wide, 97, 0)[0], 9);
  });

  test('follow the elements when they move', () => {
    const moved: Setup = { ...measured, optics: measured.optics.map((o) => (o.id === 'lens' ? { ...o, z: 120.5 } : o)) };
    const marks = byId(moved);
    expect(marks.get('m1')!.text).toBe('120.5 mm');
    expect(marks.get('m2')!.text).toBe('179.5 mm');
  });

  test('a chain shares a lane; an overlapping arrow takes the next one', () => {
    const marks = byId(measured);
    expect(marks.get('m1')!.y).toBe(marks.get('m2')!.y);
    expect(marks.get('m3')!.y).toBeGreaterThan(marks.get('m1')!.y);
  });

  test('a click on a label picks the arrow, even over an element; elsewhere the element wins', () => {
    const m3 = byId(measured).get('m3')!;
    const lensX = toScreen(wide, 97, 0)[0];
    expect(pick(wide, measured, m3.label.x + 2, m3.label.y + 2)).toEqual({ kind: 'measurement', id: 'm3' });
    expect(pick(wide, measured, (m3.x1 + m3.x2) / 2 + 60, m3.y + 1)).toEqual({ kind: 'measurement', id: 'm3' });
    expect(pick(wide, measured, toScreen(wide, 300, 0)[0] + 2, 300)).toEqual({ kind: 'element', id: 'scr' });
    expect(pick(wide, setup, lensX, 30)).toBeNull();
  });
});

describe('hover readout', () => {
  const beam = (y: number): Setup => ({
    version: 1,
    sources: [{ kind: 'gaussian', id: 'g', label: 'S2', z: 0, y, wavelengthsNm: [780, 1064], angleDeg: 0, waistRadiusMm: 0.5, waistZ: 0, m2: 1 }],
    optics: [{ kind: 'aperture', id: 'iris', label: 'Iris', z: 100, decentreMm: 0, diameterMm: 1 }],
    glasses: {},
  });
  const linesAt = (s: Setup, z: number) => hoverLines({ setup: s, selectedId: null }, traceGaussians(s, traceSetup(s).endZ), z, 0);

  test('lists w(z) for each beam and wavelength, and the position', () => {
    const lines = linesAt(beam(0), 50);
    expect(lines[0]).toBe('z 50.00 mm   y 0.000 mm');
    expect(lines.slice(1)).toEqual([expect.stringMatching(/^S2 780 nm: w = 50\d µm$/), expect.stringMatching(/^S2 1064 nm: w = 5\d\d µm$/)]);
  });

  test('skips beams that do not reach z', () => {
    expect(linesAt(beam(0), -20)).toHaveLength(1);
  });

  test('marks w unreliable past a clipping element, and notes an off-axis beam', () => {
    const lines = linesAt(beam(0.1), 150);
    expect(lines[1]).toMatch(/\(unreliable: clipped\)$/);
    expect(lines.at(-1)).toBe('Tangential (meridional) rays only — sagittal focus not computed');
  });
});

describe('two planes', () => {
  const memory = (): Storage => {
    const data = new Map<string, string>();
    return {
      getItem: (k) => data.get(k) ?? null,
      setItem: (k, v) => void data.set(k, v),
      removeItem: (k) => void data.delete(k),
      clear: () => data.clear(),
      key: () => null,
      get length() {
        return data.size;
      },
    };
  };

  test('view mode is remembered', () => {
    const storage = memory();
    expect(readViewMode(storage)).toBe('y');
    saveViewMode('stacked', storage);
    expect(storage.getItem(VIEW_MODE_KEY)).toBe('stacked');
    expect(readViewMode(storage)).toBe('stacked');
    storage.setItem(VIEW_MODE_KEY, 'sideways');
    expect(readViewMode(storage)).toBe('y');
    const throwing = { ...storage, getItem: () => { throw new Error('denied'); } } as Storage;
    expect(readViewMode(throwing)).toBe('y');
    expect(() => saveViewMode('x', { ...storage, setItem: () => { throw new Error('full'); } } as Storage)).not.toThrow();
  });

  test('stripsFor', () => {
    const views = { y: view, x: { ...view, zMin: 0, zMax: 100, yMin: -1, yMax: 1 } };
    const [single] = stripsFor('y', views, 800, 400);
    expect(stripsFor('y', views, 800, 400)).toHaveLength(1);
    expect(single!.plane).toBe('y');
    expect([single!.topPx, single!.view.widthPx, single!.view.heightPx]).toEqual([0, 800, 400]);
    expect(stripsFor('x', views, 800, 400)[0]!.plane).toBe('x');

    const stacked = stripsFor('stacked', views, 800, 401);
    expect(stacked.map((st) => st.plane)).toEqual(['y', 'x']);
    expect(stacked.map((st) => st.topPx)).toEqual([0, 200]);
    expect(stacked.map((st) => st.view.heightPx)).toEqual([200, 200]);
    expect(stacked[1]!.view.zMin).toBe(stacked[0]!.view.zMin);
    expect(stacked[1]!.view.zMax).toBe(stacked[0]!.view.zMax);
    expect(stripAt(stacked, 50).plane).toBe('y');
    expect(stripAt(stacked, 250).plane).toBe('x');
    expect(stripAt(stacked, 9999).plane).toBe('x');

    const split = stripsFor('split', views, 800, 400);
    expect(split.map((st) => st.plane)).toEqual(['split']);
  });

  test('hover shows both planes when they differ', () => {
    const s: Setup = {
      version: 1,
      sources: [{ kind: 'gaussian', id: 'g', label: 'S1', z: 0, y: 0, wavelengthsNm: [780], angleDeg: 0, waistRadiusMm: 1, waistZ: 0, m2: 1, xPlane: { waistRadiusMm: 0.3 } }],
      optics: [],
      glasses: {},
    };
    const traced = (plane: 'x' | 'y') => {
      const p = projectToPlane(s, plane);
      return traceGaussians(p, traceSetup(p).endZ);
    };
    const state = { setup: projectToPlane(s, 'x'), selectedId: null };
    const lines = hoverLines(state, traced('x'), 0, 0.5, 'x', traced('y'));
    expect(lines).toEqual(['z 0.00 mm   x 0.500 mm', 'S1 780 nm: w_y = 1.000 mm, w_x = 300 µm']);
  });

  test("no outline where the other plane's width is this plane's", () => {
    // Round, through a lens decentred in y: the planes differ, the widths never do.
    const s: Setup = {
      version: 1,
      sources: [{ kind: 'gaussian', id: 'g', label: 'S1', z: 0, y: 0, wavelengthsNm: [780], angleDeg: 0, waistRadiusMm: 1, waistZ: 0, m2: 1 }],
      optics: [{ kind: 'ideal', id: 'l', label: 'L1', z: 100, decentreMm: 0.5, tiltDeg: 0, focalLengthMm: 100, apertureMm: 25 }],
      glasses: {},
    };
    const [gy, gx] = (['y', 'x'] as const).map((plane) => traceGaussians(projectToPlane(s, plane), 300)[0]!);
    expect(envelopeEdges(view, gx!, gy!)).toEqual([]);
    expect(envelopeEdges(view, gy!).length).toBeGreaterThan(0);
  });

  test("the other plane's outline is drawn about this plane's centre line", () => {
    // 2 mm above the axis in y and 3 mm to the side in x: in the side view the x outline must sit about y = 2.
    const s: Setup = {
      version: 1,
      sources: [{ kind: 'gaussian', id: 'g', label: 'S1', z: 0, y: 2, wavelengthsNm: [780], angleDeg: 0, waistRadiusMm: 1, waistZ: 0, m2: 1, xPlane: { y: 3, waistRadiusMm: 0.3 } }],
      optics: [],
      glasses: {},
    };
    const [gy, gx] = (['y', 'x'] as const).map((plane) => traceGaussians(projectToPlane(s, plane), 100)[0]!);
    const centres = envelopeEdges(view, gx!, gy!).flatMap(([upper, lower]) => upper.map((u, i) => toWorld(view, u[0], (u[1] + lower[i]![1]) / 2)[1]));
    expect(centres.length).toBeGreaterThan(0);
    for (const c of centres) expect(c).toBeCloseTo(2, 6);
  });
});

describe('stacked layout', () => {
  const elliptical: Setup = {
    version: 1,
    sources: [{ kind: 'gaussian', id: 'g', label: 'G', z: 0, y: 0, wavelengthsNm: [780], angleDeg: 0, waistRadiusMm: 1, waistZ: 0, m2: 1, xPlane: { waistRadiusMm: 0.1 } }],
    optics: [{ kind: 'screen', id: 'scr', label: 'Scr', z: 200 }],
    glasses: {},
  };
  const planes = Object.fromEntries(
    (['y', 'x'] as const).map((plane) => {
      const setup = projectToPlane(elliptical, plane);
      const trace = traceSetup(setup);
      return [plane, { setup, trace, gaussians: traceGaussians(setup, trace.endZ) }];
    }),
  ) as Parameters<typeof fitAllPlanes>[0]['planes'];

  test('fitAllPlanes shares z and fits y and x separately', () => {
    const views = fitAllPlanes({ planes }, 800, 200);
    expect(views.x.zMin).toBe(views.y.zMin);
    expect(views.x.zMax).toBe(views.y.zMax);
    expect(views.x.yMax - views.x.yMin).toBeLessThan(views.y.yMax - views.y.yMin);
    expect([views.x.widthPx, views.x.heightPx]).toEqual([800, 200]);
  });

  test("split view's transverse range is symmetric and covers both planes", () => {
    const v = fitSplit({ planes }, 800, 400);
    expect(v.yMin).toBe(-v.yMax);
    for (let z = v.zMin; z <= v.zMax; z += (v.zMax - v.zMin) / 50) {
      for (const g of [...planes.y.gaussians, ...planes.x.gaussians]) {
        const w = radiusAt(g, z);
        if (w !== null) expect(v.yMax).toBeGreaterThanOrEqual(w);
      }
    }
  });

  test('panning one strip pans both in z', () => {
    const views = fitAllPlanes({ planes }, 800, 200);
    const next = withView(views, 'x', pan(views.x, 40, 30));
    expect(next.x.zMin).toBeCloseTo(views.x.zMin - 40 / (800 / (views.x.zMax - views.x.zMin)), 9);
    expect(next.y.zMin).toBe(next.x.zMin);
    expect(next.y.zMax).toBe(next.x.zMax);
    expect(next.x.yMax).not.toBe(views.x.yMax);
    expect([next.y.yMin, next.y.yMax]).toEqual([views.y.yMin, views.y.yMax]);
  });
});
