import { describe, expect, test } from 'vitest';
import { createPropertiesPanel, fieldsFor, focalWavelengths, parsePhaseCsv, phaseTermFields } from '../src/ui/properties';
import { createStore } from '../src/ui/store';
import type { Aperture, CatalogueLens, GaussianSource, IdealLens, PointSource, Setup } from '../src/engine/types';
import { lensPowerDpt, type TunableLens } from '../src/engine/tuning';
import { makeGlassLookup } from '../src/engine/glass';
import { catalogue, newOptic, optotuneGlasses, optotuneLenses } from '../src/ui/elements';

const ideal: IdealLens = { kind: 'ideal', id: 'l', label: 'L1', z: 0, decentreMm: 0, tiltDeg: 0, focalLengthMm: 100, apertureMm: 25 };
const aperture: Aperture = { kind: 'aperture', id: 'a', label: 'A1', z: 0, decentreMm: 0, diameterMm: 5 };
const point: PointSource = { kind: 'point', id: 's', label: 'S1', z: 0, y: 0, wavelengthsNm: [780], coneHalfAngleDeg: 5, rayCount: 11 };
const gaussian: GaussianSource = {
  kind: 'gaussian',
  id: 'g',
  label: 'G1',
  z: 0,
  y: 0,
  wavelengthsNm: [780],
  angleDeg: 0,
  waistRadiusMm: 0.5,
  waistZ: 0,
  m2: 1,
};

const spec = (fields: ReturnType<typeof fieldsFor>, key: string) => {
  const found = fields.find((f) => f.key === key);
  if (!found) throw new Error(`no field ${key}`);
  return found;
};

describe('field validation', () => {
  test('ideal lens focal length', () => {
    expect(spec(fieldsFor(ideal), 'focalLengthMm').validate(0)).toMatch(/non-zero/);
    expect(spec(fieldsFor(ideal), 'focalLengthMm').validate(-50)).toBeNull();
  });
  test('aperture diameter', () => expect(spec(fieldsFor(aperture), 'diameterMm').validate(-1)).toMatch(/greater than zero/));
  test('wavelength', () => expect(spec(fieldsFor(point), 'wavelengthsNm').validate(0)).toMatch(/greater than zero/));
  test('tilt, ray count and M² follow the file rules', () => {
    expect(spec(fieldsFor(ideal), 'tiltDeg').validate(90)).not.toBeNull();
    expect(spec(fieldsFor(point), 'rayCount').validate(2.5)).not.toBeNull();
    expect(spec(fieldsFor(gaussian), 'm2').validate(0.9)).not.toBeNull();
  });
  test('non-finite input is rejected everywhere', () => {
    for (const f of [...fieldsFor(ideal), ...fieldsFor(point)]) expect(f.validate(Number.NaN)).not.toBeNull();
  });
  test('every numeric field carries a unit or is dimensionless by name', () => {
    for (const f of fieldsFor(gaussian)) expect(f.unit !== '' || f.key === 'm2').toBe(true);
  });
  test('Fresnel focal length must be non-zero', () =>
    expect(spec(phaseTermFields({ kind: 'fresnel', focalLengthMm: 200 }), 'focalLengthMm').validate(0)).not.toBeNull());
});

describe('phase table CSV', () => {
  test('header, blank lines and CRLF', () => {
    expect(parsePhaseCsv('y_mm, phase_rad\r\n-1, 0.5\r\n\r\n0, 0\r\n1, 0.5\r\n')).toEqual({
      yMm: [-1, 0, 1],
      phaseRad: [0.5, 0, 0.5],
    });
  });
  test('no header', () => expect(parsePhaseCsv('0,1\n2,3')).toEqual({ yMm: [0, 2], phaseRad: [1, 3] }));
  test('a row with the wrong number of columns', () => expect(() => parsePhaseCsv('0,1\n2\n')).toThrow(/line 2/));
  test('a non-numeric value', () => expect(() => parsePhaseCsv('0,1\n2,abc')).toThrow(/line 2/));
  test('y must increase', () => expect(() => parsePhaseCsv('0,1\n0,2')).toThrow(/increas/));
  test('needs two rows', () => expect(() => parsePhaseCsv('y_mm,phase_rad\n0,1')).toThrow(/at least 2/));
});

describe('properties panel', () => {
  const setup: Setup = { version: 1, sources: [], optics: [ideal], glasses: {} };
  const focalInput = (panel: HTMLElement) => panel.querySelector<HTMLInputElement>('input[aria-label="Focal length (mm)"]')!;
  const enter = (input: HTMLInputElement, text: string) => {
    input.value = text;
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new Event('change'));
  };
  const mount = () => {
    const store = createStore(setup, null);
    const container = document.createElement('div');
    const panel = createPropertiesPanel(container, store);
    store.select('l');
    panel.render(store.get(), new Map());
    return { store, container };
  };

  test('invalid input shows a message and is not applied', () => {
    const { store, container } = mount();
    enter(focalInput(container), '0');
    expect(store.get().setup).toBe(setup);
    expect(container.querySelector('.field-error:not([hidden])')?.textContent).toMatch(/non-zero/);
  });

  test('valid input is applied as one undo step', () => {
    const { store, container } = mount();
    enter(focalInput(container), '-50');
    const lens = store.get().setup.optics[0] as IdealLens;
    expect(lens.focalLengthMm).toBe(-50);
    store.undo();
    expect(store.get().setup).toBe(setup);
  });
});

describe('properties panel, two planes', () => {
  const enter = (input: HTMLInputElement, text: string) => {
    input.value = text;
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new Event('change'));
  };
  const mount = (item: Setup['sources'][number] | Setup['optics'][number]) => {
    const isSrc = item.kind === 'gaussian' || item.kind === 'point' || item.kind === 'collimated';
    const setup: Setup = { version: 1, sources: isSrc ? [item as GaussianSource] : [], optics: isSrc ? [] : [item as Setup['optics'][number]], glasses: {} };
    const store = createStore(setup, null);
    const container = document.createElement('div');
    const panel = createPropertiesPanel(container, store);
    store.select(item.id);
    const render = () => panel.render(store.get(), new Map());
    store.subscribe(render);
    render();
    const input = (label: string) => container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!;
    const link = (label: string) => container.querySelector<HTMLButtonElement>(`button[aria-label="${label}: x = y"]`)!;
    return { store, container, setup, input, link };
  };

  test('link toggle unlinks and relinks as single undo steps', () => {
    const { store, setup, input, link } = mount(gaussian);
    expect(link('Waist w₀').getAttribute('aria-pressed')).toBe('true');
    link('Waist w₀').click();
    expect(link('Waist w₀').getAttribute('aria-pressed')).toBe('false');
    enter(input('Waist w₀ x (mm)'), '0.3');
    expect((store.get().setup.sources[0] as GaussianSource).xPlane).toEqual({ waistRadiusMm: 0.3 });
    link('Waist w₀').click();
    const relinked = store.get().setup.sources[0] as GaussianSource;
    expect(relinked.waistRadiusMm).toBe(0.5);
    expect(relinked.xPlane).toBeUndefined();

    const steps = [store.get().setup];
    for (let i = 0; i < 3; i++) {
      store.undo();
      steps.push(store.get().setup);
    }
    expect((steps[1]!.sources[0] as GaussianSource).xPlane).toEqual({ waistRadiusMm: 0.3 });
    expect((steps[2]!.sources[0] as GaussianSource).xPlane).toEqual({ waistRadiusMm: 0.5 });
    expect(steps[3]).toBe(setup);
  });

  test('none in both planes is refused', () => {
    const slit: Aperture = { ...aperture, xPlane: { diameterMm: Infinity } };
    const { store, container, setup, input } = mount(slit);
    expect(input('Diameter x (mm)').value).toBe('none');
    enter(input('Diameter y (mm)'), 'none');
    expect(store.get().setup).toBe(setup);
    expect(container.querySelector('.field-error:not([hidden])')?.textContent).toBe('Must be finite in at least one plane');
  });

  test('a linked field refuses none, and relinking onto none is refused', () => {
    const { store, container, setup, input, link } = mount({ ...ideal, focalLengthMm: Infinity, xPlane: { focalLengthMm: 50 } });
    link('Focal length').click();
    expect(store.get().setup).toBe(setup);
    expect(container.querySelector('.field-error:not([hidden])')?.textContent).toBe('Must have power in at least one plane');
    enter(input('Focal length y (mm)'), '80');
    link('Focal length').click();
    enter(input('Focal length (mm)'), 'none');
    expect((store.get().setup.optics[0] as IdealLens).focalLengthMm).toBe(80);
  });

  test('position fields show y and x rows', () => {
    const { store, input } = mount(ideal);
    enter(input('Decentre x (mm)'), '1.5');
    expect((store.get().setup.optics[0] as IdealLens).xPlane).toEqual({ decentreMm: 1.5 });
    expect(input('Decentre y (mm)').value).toBe('0');
  });

  test('rotation select rotates a cylindrical lens', () => {
    const prescription = catalogue.find((p) => p.cylindrical)!;
    const lens: CatalogueLens = { kind: 'lens', id: 'c', label: 'C1', z: 0, decentreMm: 0, tiltDeg: 0, prescription, flipped: false };
    const { store, container } = mount(lens);
    expect(container.textContent).toContain('Cylindrical: curved in y');
    const select = container.querySelector<HTMLSelectElement>('select[aria-label="Rotation"]')!;
    select.value = '90';
    select.dispatchEvent(new Event('change'));
    expect((store.get().setup.optics[0] as CatalogueLens).rotationDeg).toBe(90);
    expect(container.textContent).toContain('Cylindrical: curved in x');
    select.value = '0';
    select.dispatchEvent(new Event('change'));
    expect('rotationDeg' in store.get().setup.optics[0]!).toBe(false);
  });
});

describe('focalWavelengths', () => {
  test('every source wavelength once, in order; the d line when there are no sources', () => {
    const setup = (sources: Setup['sources']): Setup => ({ version: 1, sources, optics: [], glasses: {} });
    expect(focalWavelengths(setup([{ ...point, wavelengthsNm: [852, 780] }, { ...gaussian, wavelengthsNm: [780, 606] }]))).toEqual([606, 780, 852]);
    expect(focalWavelengths(setup([]))).toEqual([587.6]);
  });
});

describe('tunable lens', () => {
  const model = optotuneLenses[0]!;
  const etl = { ...(newOptic('lens', { setup: { version: 1, sources: [], optics: [], glasses: {} }, selectedId: null }, model.prescription, model.tuning) as TunableLens), id: 't' };
  const setup: Setup = { version: 1, sources: [], optics: [etl], glasses: optotuneGlasses };
  const lookup = makeGlassLookup(optotuneGlasses);
  const mount = () => {
    const store = createStore(setup, null);
    const container = document.createElement('div');
    const panel = createPropertiesPanel(container, store);
    store.select('t');
    panel.render(store.get(), new Map());
    store.subscribe(() => panel.render(store.get(), new Map()));
    return { store, container };
  };
  const power = (store: ReturnType<typeof createStore>) => lensPowerDpt(store.get().setup.optics[0] as TunableLens, 530, lookup);
  const slide = (slider: HTMLInputElement, values: number[]) => {
    for (const v of values) {
      slider.value = String(v);
      slider.dispatchEvent(new Event('input'));
    }
    slider.dispatchEvent(new Event('change'));
  };

  test('the slider spans the power range and one drag is one undo step', () => {
    const { store, container } = mount();
    const slider = container.querySelector<HTMLInputElement>('input.power-slider')!;
    expect(Number(slider.min)).toBeCloseTo(-2, 1);
    expect(Number(slider.max)).toBeCloseTo(3, 1);
    slide(slider, [0.5, 1, 1.5]);
    expect(power(store)).toBeCloseTo(1.5, 9);
    slide(slider, [-1]);
    expect(power(store)).toBeCloseTo(-1, 9);
    store.undo();
    expect(power(store)).toBeCloseTo(1.5, 9);
    store.undo();
    expect(store.get().setup).toBe(setup);
  });

  test('typing a power sets it; one outside the range is refused', () => {
    const { store, container } = mount();
    const field = container.querySelector<HTMLInputElement>('input[aria-label="Optical power (dpt)"]:not(.power-slider)')!;
    field.value = '2.25';
    field.dispatchEvent(new Event('input'));
    field.dispatchEvent(new Event('change'));
    expect(power(store)).toBeCloseTo(2.25, 9);
    field.value = '7';
    field.dispatchEvent(new Event('input'));
    field.dispatchEvent(new Event('change'));
    expect(power(store)).toBeCloseTo(2.25, 9);
    expect(container.querySelector('.field-error:not([hidden])')?.textContent).toMatch(/Must be from/);
  });
});
