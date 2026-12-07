import { lensFocalDistances, type LensFocalDistances } from '../engine/focus';
import { numberRules, type NumberRule } from '../engine/io';
import { makeGlassLookup } from '../engine/glass';
import { flipPrescription, lensThickness } from '../engine/lens';
import { curvedPlane, isLinked, LINKABLE_KEYS, planeValue, POSITION_KEYS, relink, unlink, withPlaneValue, type LinkableKey, type PlaneKey } from '../engine/planes';
import { adaptiveCurvature, curvatureForPower, isTunable, lensPowerDpt, powerRangeDpt, tuningWavelengthNm, withAdaptiveCurvature, type TunableLens } from '../engine/tuning';
import type { CatalogueLens, GlassData, Id, LensPrescription, Optic, PhaseTerm, Plane, PointSource, Setup, Slm, Source } from '../engine/types';
import { formatFull, h, numberControl, numberListControl, pickFile, textControl, type Control, type NoneOption } from './controls';
import { findElement, kindNames, updateElement } from './elements';
import type { AppState, Store } from './store';

export interface FieldSpec {
  key: string;
  label: string;
  unit: string;
  validate: (v: number) => string | null;
  /** A size or power that x can share with y ('linkable'), or a position or direction each plane has its own of. */
  plane?: 'linkable' | 'position';
  /** Accepts "none" in one plane (no power there, or open there). */
  noneAllowed?: boolean;
}

/** Why "none" can't be in both planes, by field. */
export const NONE_MESSAGES: Record<string, string> = {
  focalLengthMm: 'Must have power in at least one plane',
  diameterMm: 'Must be finite in at least one plane',
};

const DEG = '°';
const DEFAULT_CONE_DEG = 5;

const ruleCheck = (r: NumberRule) => (v: number) =>
  !Number.isFinite(v) ? 'Must be a finite number' : r.ok(v) ? null : `Must be ${r.expected}`;
const planeOf = (key: string): FieldSpec['plane'] =>
  (POSITION_KEYS as readonly string[]).includes(key) ? 'position' : (LINKABLE_KEYS as readonly string[]).includes(key) ? 'linkable' : undefined;
const field = (key: string, label: string, unit: string, r: NumberRule): FieldSpec => {
  const plane = planeOf(key);
  return { key, label, unit, validate: ruleCheck(r), ...(plane ? { plane } : {}), ...(key in NONE_MESSAGES ? { noneAllowed: true } : {}) };
};

/** A field's label in one plane: "Height y" → "Height x", "Decentre" → "Decentre x". */
export const planeLabel = (label: string, plane: Plane) => (/ y$/.test(label) ? label.replace(/ y$/, ` ${plane}`) : `${label} ${plane}`);

/** Every numeric property of an element; `wavelengthsNm` is a list, each entry checked by `validate`. */
export function fieldsFor(item: Source | Optic): FieldSpec[] {
  const { finite, positive, nonNegative, nonZero, tilt, cone, count, m2 } = numberRules;
  const sourceBase = [field('z', 'z', 'mm', finite), field('y', 'Height y', 'mm', finite), field('wavelengthsNm', 'Wavelengths', 'nm', positive)];
  const placement = (zLabel: string) => [
    field('z', zLabel, 'mm', finite),
    field('decentreMm', 'Decentre', 'mm', finite),
    field('tiltDeg', 'Tilt', DEG, tilt),
  ];
  switch (item.kind) {
    case 'point':
      return [...sourceBase, field('coneHalfAngleDeg', 'Cone half-angle', DEG, cone), field('rayCount', 'Ray count', '', count)];
    case 'collimated':
      return [
        ...sourceBase,
        field('widthMm', 'Full width', 'mm', nonNegative),
        field('angleDeg', 'Field angle', DEG, finite),
        field('rayCount', 'Ray count', '', count),
      ];
    case 'gaussian':
      return [
        { ...sourceBase[0]!, label: 'Start z' },
        ...sourceBase.slice(1),
        field('angleDeg', 'Angle', DEG, finite),
        field('waistRadiusMm', 'Waist w₀', 'mm', positive),
        field('waistZ', 'Waist z', 'mm', finite),
        field('m2', 'M²', '', m2),
      ];
    case 'lens':
      return placement('Vertex z');
    case 'ideal':
      return [...placement('z'), field('focalLengthMm', 'Focal length', 'mm', nonZero), field('apertureMm', 'Aperture ⌀', 'mm', positive)];
    case 'slm':
      return [
        ...placement('z'),
        field('apertureMm', 'Aperture', 'mm', positive),
        field('pixelPitchUm', 'Pixel pitch', 'µm', positive),
        field('designWavelengthNm', 'Design λ₀', 'nm', positive),
      ];
    case 'aperture':
      return [field('z', 'z', 'mm', finite), field('decentreMm', 'Decentre', 'mm', finite), field('diameterMm', 'Diameter', 'mm', positive)];
    case 'screen':
      return [field('z', 'z', 'mm', finite)];
  }
}

export function phaseTermFields(term: PhaseTerm): FieldSpec[] {
  switch (term.kind) {
    case 'fresnel':
      return [field('focalLengthMm', 'f at λ₀', 'mm', numberRules.nonZero)];
    case 'blaze':
      return [field('angleDeg', 'Deflection at λ₀', DEG, numberRules.finite)];
    case 'polynomial':
      return [field('coefficientsRad', 'a₁, a₂, …', 'rad', numberRules.finite)];
    case 'table':
      return [];
  }
}

const phaseTermNames: Record<PhaseTerm['kind'], string> = {
  fresnel: 'Fresnel lens',
  blaze: 'Blaze',
  polynomial: 'Polynomial Σ aₖ (y/R)ᵏ, R = aperture/2',
  table: 'Table',
};

function csvNumber(cell: string): number {
  return cell === '' ? Number.NaN : Number(cell);
}

/** Reads a `y_mm, phase_rad` table; an optional header line and `#` comments are skipped. */
export function parsePhaseCsv(text: string): { yMm: number[]; phaseRad: number[] } {
  const yMm: number[] = [];
  const phaseRad: number[] = [];
  let first = true;
  text
    .replace(/^﻿/, '')
    .split(/\r?\n/)
    .forEach((raw, index) => {
      const line = raw.trim();
      if (line === '' || line.startsWith('#')) return;
      const lineNo = index + 1;
      const cells = line.split(/\s*[,;\t]\s*/);
      const isFirst = first;
      first = false;
      if (isFirst && cells.some((c) => !Number.isFinite(csvNumber(c)))) return;
      if (cells.length !== 2) throw new Error(`line ${lineNo}: expected 2 columns (y_mm, phase_rad), found ${cells.length}`);
      const [y, phase] = cells.map(csvNumber) as [number, number];
      if (!Number.isFinite(y) || !Number.isFinite(phase)) throw new Error(`line ${lineNo}: "${line}" is not two numbers`);
      const previous = yMm[yMm.length - 1];
      if (previous !== undefined && y <= previous) {
        throw new Error(`line ${lineNo}: y_mm must increase strictly (${y} after ${previous})`);
      }
      yMm.push(y);
      phaseRad.push(phase);
    });
  if (yMm.length < 2) throw new Error(`needs at least 2 rows of y_mm, phase_rad; found ${yMm.length}`);
  return { yMm, phaseRad };
}

type Item = Source | Optic;
type Bag = Record<string, unknown>;

let fieldSerial = 0;

function fieldRow(label: string, unit: string, control: Control, extra?: Node): HTMLElement {
  const id = `field-${++fieldSerial}`;
  control.input.id = id;
  return h(
    'div',
    { class: 'field' },
    h('label', { for: id, title: label }, label),
    control.input,
    h('span', { class: 'unit' }, unit),
    extra,
    control.message,
  );
}

/** A field's y and x rows, kept side by side on one line of the fields grid. */
const planeRows = (y: HTMLElement, x: HTMLElement) => h('div', { class: 'plane-rows' }, y, x);

/** What the panel's layout depends on: a change rebuilds it. */
function shapeOf(item: Item | undefined, phasePlane: Plane): string {
  if (!item) return '';
  const phase = item.kind === 'slm' ? (planeValue(item, 'phase', phasePlane) as PhaseTerm[]).map((t) => t.kind).join(',') : '';
  const unlinked = LINKABLE_KEYS.filter((k) => k in item && !isLinked(item, k)).join(',');
  return `${item.id}|${item.kind}|${phasePlane}|${phase}|${unlinked}`;
}

function radius(curvature: number): string {
  return curvature === 0 ? '∞' : (1 / curvature).toFixed(2);
}

/** With no sources there is no wavelength to use, so the focal distances are given at the d line. */
export const REFERENCE_WAVELENGTH_NM = 587.6;

/** The wavelengths a lens's focal distances are shown at: every source wavelength, else the d line. */
export function focalWavelengths(setup: Setup): number[] {
  const all = [...new Set(setup.sources.flatMap((s) => s.wavelengthsNm))].sort((a, b) => a - b);
  return all.length ? all : [REFERENCE_WAVELENGTH_NM];
}

// The full-aperture focus traces two fans per wavelength; a drag changes z only, so keep it by prescription.
const focalMemo = new WeakMap<Record<string, GlassData>, WeakMap<LensPrescription, Map<string, (LensFocalDistances | null)[]>>>();
function memoFocalDistances(lens: CatalogueLens, wavelengthsNm: number[], glasses: Record<string, GlassData>) {
  let byPrescription = focalMemo.get(glasses);
  if (!byPrescription) focalMemo.set(glasses, (byPrescription = new WeakMap()));
  let byKey = byPrescription.get(lens.prescription);
  if (!byKey) byPrescription.set(lens.prescription, (byKey = new Map()));
  const key = `${lens.flipped}|${wavelengthsNm.join(',')}`;
  let rows = byKey.get(key);
  if (!rows) byKey.set(key, (rows = lensFocalDistances(lens, wavelengthsNm, glasses)));
  return rows;
}

/** Focal length in mm for a power in dioptres, as text: ∞ at zero power. */
export function focalLengthText(powerDpt: number): string {
  if (!Number.isFinite(powerDpt)) return '—';
  return Math.abs(powerDpt) < 1e-9 ? '∞' : `${(1000 / powerDpt).toFixed(1)} mm`;
}

const distance = (v: number | null) => (v === null || !Number.isFinite(v) ? '—' : v.toFixed(3));

export interface PropertiesPanel {
  render(state: AppState, warnings: Map<Id, string[]>): void;
}

export function createPropertiesPanel(container: HTMLElement, store: Store): PropertiesPanel {
  let shape: string | null = null;
  let current: Item | undefined;
  /** Which plane's SLM phase list is shown and edited. */
  let phasePlane: Plane = 'y';
  let currentSetup: Setup | undefined;
  let refreshers: (() => void)[] = [];
  const warningsBox = h('ul', { class: 'prop-warnings' });

  const update = (label: string, change: (item: Item) => Item) => {
    const target = current;
    if (!target) return;
    store.apply((s) => updateElement(s, target.id, change), `${label} of ${target.label || kindNames[target.kind]}`);
  };
  const setKey = (key: string, label: string, value: unknown) =>
    update(`Set ${label}`, (item) => ({ ...item, [key]: value }) as Item);
  const read = (key: string) => (current as unknown as Bag)[key];
  const readIn = (key: string, plane: Plane) => planeValue(current!, key as PlaneKey, plane);
  const setIn = (key: string, plane: Plane, label: string, value: unknown) =>
    update(`Set ${label}`, (item) => withPlaneValue(item, key as PlaneKey, plane, value));

  /** A number field in one plane. Linked, the y value is both planes', so "none" there would be none in both. */
  function planeControl(spec: FieldSpec, plane: Plane, label: string, linked: boolean): Control {
    const other: Plane = plane === 'y' ? 'x' : 'y';
    const none: NoneOption | undefined = spec.noneAllowed
      ? { otherIsNone: () => linked || readIn(spec.key, other) === Infinity, message: NONE_MESSAGES[spec.key]! }
      : undefined;
    const control = numberControl({
      spec: { ...spec, label },
      read: () => readIn(spec.key, plane) as number,
      commit: (v) => setIn(spec.key, plane, label, v),
      ...(none ? { none } : {}),
    });
    refreshers.push(control.refresh);
    return control;
  }

  /** The `x = y` toggle: off gives x its own value (from y's); on drops it, refusing when y is none. */
  function linkToggle(spec: FieldSpec): { button: HTMLButtonElement; message: HTMLElement } {
    const key = spec.key as LinkableKey;
    const button = h('button', { class: 'toggle link', 'aria-label': `${spec.label}: x = y`, title: 'Use the same value in x as in y' }, 'x = y');
    const message = h('span', { class: 'field-error', role: 'alert' });
    message.hidden = true;
    button.addEventListener('click', () => {
      if (!current) return;
      if (isLinked(current, key)) return update(`Unlink ${spec.label}`, (item) => unlink(item, key));
      if (spec.noneAllowed && readIn(key, 'y') === Infinity) {
        message.textContent = NONE_MESSAGES[key]!;
        message.hidden = false;
        return;
      }
      update(`Link ${spec.label}`, (item) => relink(item, key));
    });
    refreshers.push(() => button.setAttribute('aria-pressed', String(current !== undefined && isLinked(current, key))));
    return { button, message };
  }

  function linkableRows(spec: FieldSpec): HTMLElement[] {
    const linked = isLinked(current!, spec.key as LinkableKey);
    const toggle = linkToggle(spec);
    const row = (plane: Plane, label: string) =>
      spec.key === 'coneHalfAngleDeg' ? coneRow(spec, plane, label) : fieldRow(label, spec.unit, planeControl(spec, plane, label, linked));
    if (linked) {
      const only = row('y', spec.label);
      only.classList.add('linkable');
      only.insertBefore(toggle.button, only.querySelector('.unit')!.nextSibling);
      only.append(toggle.message);
      return [only];
    }
    const [y, x] = (['y', 'x'] as const).map((plane) => row(plane, planeLabel(spec.label, plane)));
    for (const r of [y!, x!]) r.classList.add('linkable');
    y!.insertBefore(toggle.button, y!.querySelector('.unit')!.nextSibling);
    y!.append(toggle.message);
    return [planeRows(y!, x!)];
  }

  function numericFields(item: Item): HTMLElement {
    const grid = h('div', { class: 'fields' });
    const label = textControl({ label: 'Label', read: () => current?.label ?? '', commit: (v) => setKey('label', 'label', v) });
    refreshers.push(label.refresh);
    grid.append(fieldRow('Label', '', label));
    for (const spec of fieldsFor(item)) {
      if (spec.key === 'wavelengthsNm') {
        const control = numberListControl({
          spec,
          allowEmpty: false,
          read: () => read(spec.key) as number[],
          commit: (v) => setKey(spec.key, spec.label, v),
        });
        refreshers.push(control.refresh);
        grid.append(fieldRow(spec.label, spec.unit, control));
      } else if (spec.plane === 'linkable') {
        grid.append(...linkableRows(spec));
      } else if (spec.plane === 'position') {
        const [y, x] = (['y', 'x'] as const).map((plane) => {
          const label = planeLabel(spec.label, plane);
          return fieldRow(label, spec.unit, planeControl(spec, plane, label, false));
        });
        grid.append(planeRows(y!, x!));
      } else {
        const control = numberControl({ spec, read: () => read(spec.key) as number, commit: (v) => setKey(spec.key, spec.label, v) });
        refreshers.push(control.refresh);
        grid.append(fieldRow(spec.label, spec.unit, control));
      }
    }
    return grid;
  }

  function coneRow(spec: FieldSpec, plane: Plane, label: string): HTMLElement {
    const cone = () => readIn(spec.key, plane) as number | 'fill';
    const control = numberControl({
      spec: { ...spec, label },
      read: () => (cone() === 'fill' ? Number.NaN : (cone() as number)),
      commit: (v) => setIn(spec.key, plane, label, v),
    });
    const fill = h('input', { type: 'checkbox' });
    fill.addEventListener('change', () => setIn(spec.key, plane, label, fill.checked ? 'fill' : DEFAULT_CONE_DEG));
    refreshers.push(() => {
      fill.checked = cone() === 'fill';
      control.input.disabled = fill.checked;
      control.input.placeholder = fill.checked ? 'fill' : '';
      control.refresh();
    });
    return fieldRow(label, spec.unit, control, h('label', { class: 'check' }, fill, 'fill first optic'));
  }

  /** Slider and field for a tunable lens's power; each sets the adaptive surface's curvature. */
  function tuningSection(): HTMLElement {
    const lens = () => current as TunableLens;
    const id = lens().id;
    const lookup = () => makeGlassLookup(currentSetup?.glasses ?? {});
    const wavelength = () => tuningWavelengthNm(lens());
    const range = () => powerRangeDpt(lens(), wavelength(), lookup());
    const power = () => lensPowerDpt(lens(), wavelength(), lookup());
    const setPower = (target: number, opts?: { coalesce?: string }) =>
      store.apply(
        (s) =>
          updateElement(s, id, (item) => {
            const l = item as TunableLens;
            return withAdaptiveCurvature(l, curvatureForPower(l, target, tuningWavelengthNm(l), makeGlassLookup(s.glasses)));
          }),
        `Tune ${lens().label || lens().prescription.partNumber}`,
        opts,
      );

    const slider = h('input', { type: 'range', class: 'power-slider', 'aria-label': 'Optical power (dpt)' });
    let dragSerial = 0;
    slider.addEventListener('input', () => setPower(Number(slider.value), { coalesce: `tune:${id}:${dragSerial}` }));
    slider.addEventListener('change', () => dragSerial++);
    const lo = h('span', { class: 'muted num' });
    const hi = h('span', { class: 'muted num' });
    const powerSpec: FieldSpec = {
      key: 'powerDpt',
      label: 'Optical power',
      unit: 'dpt',
      validate: (v) => {
        const [a, b] = range();
        if (!Number.isFinite(v)) return 'Must be a finite number';
        return v >= a - 1e-9 && v <= b + 1e-9 ? null : `Must be from ${a.toFixed(3)} to ${b.toFixed(3)} dpt`;
      },
    };
    const powerControl = numberControl({ spec: powerSpec, read: () => Number(power().toFixed(4)), commit: (v) => setPower(v) });
    const focal = h('span', { class: 'num' });
    const membrane = h('span', { class: 'num' });
    const note = h('p', { class: 'muted focal-note' });
    refreshers.push(powerControl.refresh, () => {
      const [a, b] = range();
      const p = power();
      slider.min = String(a);
      slider.max = String(b);
      slider.step = 'any';
      slider.value = String(p);
      lo.textContent = a.toFixed(2);
      hi.textContent = b.toFixed(2);
      focal.textContent = focalLengthText(p);
      const c = adaptiveCurvature(lens());
      membrane.textContent = c === 0 ? 'flat' : `R ${(1 / c).toFixed(1)} mm`;
      note.textContent =
        `Power of the whole lens, paraxial, at ${formatFull(wavelength())} nm (the design wavelength of Optotune's Zemax model). ` +
        `Setting it solves for the curvature of the adaptive surface (surface ${lens().tuning.surface + 1} below) within the nominal drive range; ` +
        'every surface is then traced as for any catalogue lens.';
    });
    return h(
      'div',
      { class: 'tunable' },
      h('div', { class: 'section-head' }, 'Focus tuning'),
      h('div', { class: 'slider-row' }, lo, slider, hi),
      h('div', { class: 'fields' }, fieldRow('Optical power', 'dpt', powerControl)),
      h('dl', { class: 'facts' }, h('dt', {}, 'Focal length'), h('dd', {}, focal), h('dt', {}, 'Adaptive surface'), h('dd', {}, membrane)),
      note,
    );
  }

  function lensSection(): HTMLElement {
    const lens = () => current as CatalogueLens;
    const p = lens().prescription;
    const sourceText = p.source === 'zmx' ? 'from Zemax file' : 'from drawing';
    const sourceNode = /^https?:\/\//.test(p.sourceRef)
      ? h('a', { href: p.sourceRef, target: '_blank', rel: 'noopener' }, sourceText)
      : h('span', { title: p.sourceRef }, sourceText);
    const flip = h('input', { type: 'checkbox' });
    flip.addEventListener('change', () =>
      update(flip.checked ? 'Flip' : 'Unflip', (item) => ({ ...(item as CatalogueLens), flipped: flip.checked })),
    );
    const body = h('tbody');
    const focalBody = h('tbody');
    const focalNote = h('p', { class: 'muted focal-note' });
    const thickness = h('span', { class: 'num' });
    const hasConic = p.surfaces.some((s) => s.conic !== 0);
    const hasAsphere = p.surfaces.some((s) => s.asphere.length > 0);
    const rectangular = p.surfaces.some((s) => s.semiDiameterXMm !== undefined && s.semiDiameterXMm !== s.semiDiameterMm);
    const curved = h('dd', {});
    const rotation = h('select', { 'aria-label': 'Rotation' }, h('option', { value: '0' }, '0°'), h('option', { value: '90' }, '90°'));
    rotation.addEventListener('change', () =>
      update(rotation.value === '90' ? 'Rotate 90°' : 'Rotate 0°', (item) => {
        const { rotationDeg: _, ...rest } = item as CatalogueLens;
        return rotation.value === '90' ? { ...rest, rotationDeg: 90 } : rest;
      }),
    );
    refreshers.push(() => {
      curved.textContent = `Cylindrical: curved in ${curvedPlane(lens()) ?? 'y'}`;
      rotation.value = lens().rotationDeg === 90 ? '90' : '0';
      flip.checked = lens().flipped;
      const shown = lens().flipped ? flipPrescription(lens().prescription) : lens().prescription;
      thickness.textContent = `${formatFull(lensThickness(shown))} mm`;
      if (currentSetup) {
        const wavelengths = focalWavelengths(currentSetup);
        const rows = memoFocalDistances(lens(), wavelengths, currentSetup.glasses);
        focalBody.replaceChildren(
          ...rows.map((r, i) =>
            h(
              'tr',
              {},
              h('td', { class: 'num' }, formatFull(wavelengths[i]!)),
              ...(r === null
                ? [h('td', { colspan: '3', class: 'muted' }, 'unknown glass')]
                : [
                    h('td', { class: 'num' }, distance(r.eflMm)),
                    h('td', { class: 'num' }, distance(r.frontMm), h('span', { class: 'muted' }, ` / ${distance(r.frontBestMm)}`)),
                    h('td', { class: 'num' }, distance(r.backMm), h('span', { class: 'muted' }, ` / ${distance(r.backBestMm)}`)),
                  ]),
            ),
          ),
        );
        focalNote.textContent =
          (currentSetup.sources.length ? '' : `No sources, so shown at the d line (${REFERENCE_WAVELENGTH_NM} nm). `) +
          'Paraxial / full clear aperture. Front: first vertex to the point imaged to infinity. ' +
          'Back: last vertex to the focus of collimated light.';
      }
      body.replaceChildren(
        ...shown.surfaces.map((s, i) =>
          h(
            'tr',
            {},
            h('td', {}, String(i + 1)),
            h('td', { class: 'num' }, radius(s.curvature)),
            h('td', { class: 'num' }, formatFull(s.thicknessToNextMm)),
            h('td', {}, s.glassAfter ?? 'air'),
            h(
              'td',
              { class: 'num' },
              s.semiDiameterXMm !== undefined && s.semiDiameterXMm !== s.semiDiameterMm
                ? `${formatFull(2 * s.semiDiameterXMm)} × ${formatFull(2 * s.semiDiameterMm)}`
                : formatFull(2 * s.semiDiameterMm),
            ),
            hasConic && h('td', { class: 'num' }, formatFull(s.conic)),
            hasAsphere && h('td', { class: 'num' }, s.asphere.length ? `${s.asphere.length} terms` : '—'),
          ),
        ),
      );
    });
    return h(
      'div',
      { class: 'lens-info' },
      h(
        'dl',
        { class: 'facts' },
        h('dt', {}, 'Part'),
        h('dd', {}, `${p.partNumber}`, p.vendor && h('span', { class: 'muted' }, ` · ${p.vendor}`)),
        h('dt', {}, 'Data'),
        h('dd', {}, sourceNode),
        h('dt', {}, 'Centre thickness'),
        h('dd', {}, thickness),
        p.cylindrical && h('dt', {}, 'Shape'),
        p.cylindrical && curved,
        (p.cylindrical || rectangular) && h('dt', {}, h('label', {}, 'Rotation')),
        (p.cylindrical || rectangular) && h('dd', {}, rotation, h('span', { class: 'muted' }, ' about the axis')),
      ),
      h('label', { class: 'check flip' }, flip, 'Flip (light meets the last surface first)'),
      isTunable(lens()) ? tuningSection() : null,
      h(
        'table',
        { class: 'surfaces' },
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            h('th', { title: 'In the order the light meets them' }, '#'),
            h('th', { class: 'num' }, 'R (mm)'),
            h('th', { class: 'num' }, 't (mm)'),
            h('th', {}, 'Glass after'),
            h('th', { class: 'num', title: rectangular ? 'Rectangular: x × y in the lens’s own axes' : undefined }, '⌀ (mm)'),
            hasConic && h('th', { class: 'num' }, 'Conic'),
            hasAsphere && h('th', { class: 'num' }, 'Asphere'),
          ),
        ),
        body,
      ),
      h('div', { class: 'section-head' }, 'Focal distances', p.cylindrical && h('span', { class: 'muted' }, ' — in the curved plane')),
      h(
        'table',
        { class: 'surfaces focal' },
        h(
          'thead',
          {},
          h(
            'tr',
            {},
            h('th', { class: 'num' }, 'λ (nm)'),
            h('th', { class: 'num', title: 'Effective focal length' }, 'EFL (mm)'),
            h('th', { class: 'num', title: 'Front working distance: paraxial / full aperture' }, 'Front WD (mm)'),
            h('th', { class: 'num', title: 'Back working distance: paraxial / full aperture' }, 'Back WD (mm)'),
          ),
        ),
        focalBody,
      ),
      focalNote,
    );
  }

  function phaseSection(slm: Slm): HTMLElement {
    const plane = phasePlane;
    const terms = () => planeValue(current!, 'phase', plane) as PhaseTerm[];
    const setTerms = (label: string, next: PhaseTerm[]) =>
      update(plane === 'x' ? `${label} (x)` : label, (item) => withPlaneValue(item, 'phase', plane, next));
    const shown = planeValue(slm, 'phase', plane) as PhaseTerm[];
    const follows = plane === 'x' && slm.xPlane?.phase === undefined;
    const planeSwitch = h(
      'div',
      { class: 'segmented phase-plane', role: 'group', 'aria-label': 'Phase terms in plane' },
      ...(['y', 'x'] as const).map((p) => {
        const b = h('button', { class: 'toggle', 'aria-pressed': String(p === plane) }, p);
        b.addEventListener('click', () => {
          if (phasePlane === p || !current) return;
          phasePlane = p;
          render();
        });
        return b;
      }),
    );
    const termCard = (term: PhaseTerm, index: number) => {
      const remove = h('button', { class: 'icon-btn', title: 'Remove this term', 'aria-label': `Remove ${phaseTermNames[term.kind]} term` }, '×');
      remove.addEventListener('click', () => setTerms('Remove phase term', terms().filter((_, i) => i !== index)));
      const card = h('div', { class: 'term' }, h('div', { class: 'term-head' }, h('span', {}, phaseTermNames[term.kind]), remove));
      const termValue = (key: string) => (terms()[index] as unknown as Bag)[key];
      const setTermValue = (key: string, label: string, value: unknown) =>
        setTerms(
          `Set ${label}`,
          terms().map((t, i) => (i === index ? ({ ...t, [key]: value } as PhaseTerm) : t)),
        );
      const grid = h('div', { class: 'fields' });
      for (const spec of phaseTermFields(term)) {
        const control =
          spec.key === 'coefficientsRad'
            ? numberListControl({
                spec,
                allowEmpty: true,
                read: () => termValue(spec.key) as number[],
                commit: (v) => setTermValue(spec.key, 'polynomial coefficients', v),
              })
            : numberControl({ spec, read: () => termValue(spec.key) as number, commit: (v) => setTermValue(spec.key, spec.label, v) });
        refreshers.push(control.refresh);
        grid.append(fieldRow(spec.label, spec.unit, control));
      }
      if (term.kind === 'table') {
        const summary = h('div', { class: 'term-summary num' });
        refreshers.push(() => {
          const t = terms()[index];
          if (t?.kind !== 'table') return;
          const lo = Math.min(...t.phaseRad);
          const hi = Math.max(...t.phaseRad);
          summary.textContent =
            `${t.yMm.length} points, y ${formatFull(t.yMm[0]!)} … ${formatFull(t.yMm[t.yMm.length - 1]!)} mm, ` +
            `φ ${formatFull(lo)} … ${formatFull(hi)} rad`;
        });
        card.append(summary);
      }
      card.append(grid);
      return card;
    };

    const csvError = h('span', { class: 'field-error', role: 'alert' });
    csvError.hidden = true;
    const addButton = (label: string, term: PhaseTerm) => {
      const b = h('button', {}, label);
      b.addEventListener('click', () => setTerms(`Add ${term.kind} term`, [...terms(), term]));
      return b;
    };
    const loadCsv = h('button', {}, 'Load table from CSV…');
    loadCsv.addEventListener('click', async () => {
      const file = await pickFile('.csv,text/csv,text/plain');
      if (!file) return;
      try {
        const table = parsePhaseCsv(await file.text());
        csvError.hidden = true;
        setTerms('Load phase table', [...terms(), { kind: 'table', ...table }]);
      } catch (e) {
        csvError.textContent = `${file.name}: ${(e as Error).message}`;
        csvError.hidden = false;
      }
    });

    return h(
      'div',
      { class: 'phase' },
      h('div', { class: 'section-head' }, `Phase profile φ₀(${plane})`, h('span', { class: 'muted' }, ' — sum of the terms, at λ₀'), planeSwitch),
      follows ? h('p', { class: 'muted follows-y' }, "Follows y's lens terms (Fresnel and even polynomial orders)") : null,
      shown.length === 0 ? h('p', { class: 'muted empty-terms' }, 'No phase terms: the SLM acts as a plain window.') : null,
      ...shown.map(termCard),
      h(
        'div',
        { class: 'term-actions' },
        addButton('+ Fresnel lens', { kind: 'fresnel', focalLengthMm: 500 }),
        addButton('+ Blaze', { kind: 'blaze', angleDeg: 0.5 }),
        addButton('+ Polynomial', { kind: 'polynomial', coefficientsRad: [0] }),
        loadCsv,
      ),
      csvError,
    );
  }

  function build(item: Item | undefined) {
    refreshers = [];
    if (!item) {
      container.replaceChildren(h('p', { class: 'muted placeholder' }, 'Select an element in the table to edit it.'));
      return;
    }
    const title = h('span', { class: 'prop-title' });
    refreshers.push(() => (title.textContent = current?.label ?? ''));
    const sections = [
      h('div', { class: 'prop-head' }, h('span', { class: 'prop-kind' }, kindNames[item.kind]), title),
      warningsBox,
      numericFields(item),
    ];
    if (item.kind === 'lens') sections.push(lensSection());
    if (item.kind === 'slm') sections.push(phaseSection(item));
    container.replaceChildren(...sections);
  }

  let last: { state: AppState; warnings: Map<Id, string[]> } | null = null;
  function render(state = last!.state, warnings = last!.warnings) {
    last = { state, warnings };
    const next = findElement(state.setup, state.selectedId);
    if (next?.id !== current?.id) phasePlane = 'y';
    current = next;
    currentSetup = state.setup;
    const nextShape = shapeOf(current, phasePlane);
    if (nextShape !== shape) {
      shape = nextShape;
      build(current);
    }
    const messages = current ? (warnings.get(current.id) ?? []) : [];
    warningsBox.replaceChildren(...messages.map((m) => h('li', {}, m)));
    warningsBox.hidden = messages.length === 0;
    for (const refresh of refreshers) refresh();
  }

  return { render: (state, warnings) => render(state, warnings) };
}
