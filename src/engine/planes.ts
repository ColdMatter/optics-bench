// Two planes in one setup. A Setup keeps the y-plane values in its ordinary fields and, per element,
// an optional `xPlane` with what differs in x. `projectToPlane` turns it into an ordinary single-plane
// Setup, with the same ids, that the tracer, Gaussian, focus and solver code runs on unchanged.
import type { CatalogueLens, LensPrescription, Optic, PhaseTerm, Plane, Setup, Source, XPlane } from './types';

/** Fields that are positions or directions: never linked, and 0 in x unless set. */
export const POSITION_KEYS = ['y', 'angleDeg', 'decentreMm'] as const;
/** Sizes and powers: linked (x = y) unless set in `xPlane`. */
export const LINKABLE_KEYS = [
  'coneHalfAngleDeg',
  'widthMm',
  'waistRadiusMm',
  'waistZ',
  'm2',
  'focalLengthMm',
  'apertureMm',
  'diameterMm',
] as const;
export type PositionKey = (typeof POSITION_KEYS)[number];
export type LinkableKey = (typeof LINKABLE_KEYS)[number];
export type PlaneKey = PositionKey | LinkableKey | 'phase';

type Item = Source | Optic;
type Bag = Record<string, unknown>;

const xOf = (item: Item): XPlane | undefined => (item as { xPlane?: XPlane }).xPlane;
const isPosition = (key: PlaneKey): key is PositionKey => (POSITION_KEYS as readonly string[]).includes(key);

/** The plane a cylindrical lens is curved in, or null for a lens that isn't cylindrical. */
export function curvedPlane(lens: CatalogueLens): Plane | null {
  if (!lens.prescription.cylindrical) return null;
  return lens.rotationDeg === 90 ? 'x' : 'y';
}

/** The terms of an SLM phase that are a lens in both planes: Fresnel terms and even polynomial orders. */
export function symmetricPhase(terms: PhaseTerm[]): PhaseTerm[] {
  const out: PhaseTerm[] = [];
  for (const term of terms) {
    if (term.kind === 'fresnel') out.push(term);
    else if (term.kind === 'polynomial') {
      // coefficientsRad[i] multiplies (y/R)^(i+1), so odd i are the even orders.
      const even = term.coefficientsRad.map((a, i) => (i % 2 === 1 ? a : 0));
      if (even.some((a) => a !== 0)) out.push({ kind: 'polynomial', coefficientsRad: even });
    }
  }
  return out;
}

// One projected prescription per (prescription, flat, local axis), so memos keyed by prescription keep working.
const prescriptionMemo = new WeakMap<LensPrescription, Map<string, LensPrescription>>();
/** Prescriptions a projection made flat: a cylinder seen side on, which has no power in that plane. */
const flattened = new WeakSet<LensPrescription>();

/** Whether a projection flattened this prescription (a cylinder in its flat plane), so it focuses nothing there. */
export const isFlattened = (p: LensPrescription): boolean => flattened.has(p);

/** The prescription as one plane sees it: half-widths along the local axis in that plane, flat if the lens is a cylinder seen side on. */
function planePrescription(p: LensPrescription, useLocalX: boolean): LensPrescription {
  const flat = p.cylindrical === true && useLocalX;
  const rectangular = p.surfaces.some((s) => s.semiDiameterXMm !== undefined);
  if (!flat && !p.cylindrical && !rectangular) return p;
  const key = `${flat}|${useLocalX}`;
  let byKey = prescriptionMemo.get(p);
  if (!byKey) prescriptionMemo.set(p, (byKey = new Map()));
  let out = byKey.get(key);
  if (!out) {
    const { cylindrical: _, ...rest } = p;
    out = {
      ...rest,
      surfaces: p.surfaces.map(({ semiDiameterXMm, ...s }) => ({
        ...s,
        semiDiameterMm: useLocalX ? (semiDiameterXMm ?? s.semiDiameterMm) : s.semiDiameterMm,
        ...(flat ? { curvature: 0, conic: 0, asphere: [] } : {}),
      })),
    };
    byKey.set(key, out);
    if (flat) flattened.add(out);
  }
  return out;
}

function projectItem<T extends Item>(item: T, plane: Plane): T {
  const bag = item as unknown as Bag;
  const lens = item.kind === 'lens' ? (item as CatalogueLens) : null;
  if (plane === 'y') {
    const prescription = lens ? planePrescription(lens.prescription, lens.rotationDeg === 90) : undefined;
    if (!('xPlane' in bag) && !(lens && ('rotationDeg' in lens || prescription !== lens.prescription))) return item;
    const { xPlane: _x, rotationDeg: _r, ...rest } = bag;
    return (lens ? { ...rest, prescription } : rest) as unknown as T;
  }
  const { xPlane, rotationDeg: _r, ...rest } = bag as Bag & { xPlane?: XPlane };
  const out: Bag = { ...rest };
  for (const key of POSITION_KEYS) if (key in out) out[key] = 0;
  if ('tiltDeg' in out) out.tiltDeg = 0;
  const { phase, ...x } = xPlane ?? {};
  Object.assign(out, x);
  if (item.kind === 'slm') out.phase = phase ?? symmetricPhase(item.phase);
  if (lens) out.prescription = planePrescription(lens.prescription, lens.rotationDeg !== 90);
  return out as unknown as T;
}

function project(setup: Setup, plane: Plane): Setup {
  const sources = setup.sources.map((s) => projectItem(s, plane));
  const optics = setup.optics.map((o) => projectItem(o, plane));
  const same = sources.every((s, i) => s === setup.sources[i]) && optics.every((o, i) => o === setup.optics[i]);
  return same ? setup : { ...setup, sources, optics };
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => k in (b as Bag) && deepEqual((a as Bag)[k], (b as Bag)[k]));
}

// Elements compare structurally, prescriptions by reference (the memo above makes equal ones identical).
function sameElement(a: Item, b: Item): boolean {
  const ba = a as unknown as Bag;
  const bb = b as unknown as Bag;
  const keys = new Set([...Object.keys(ba), ...Object.keys(bb)]);
  for (const k of keys) {
    if (k === 'prescription' ? ba[k] !== bb[k] : !deepEqual(ba[k], bb[k])) return false;
  }
  return true;
}

interface Projections {
  y: Setup;
  x: Setup;
  identical: boolean;
}
const projectionMemo = new WeakMap<Setup, Projections>();

function projections(setup: Setup): Projections {
  let found = projectionMemo.get(setup);
  if (!found) {
    const y = project(setup, 'y');
    const x = project(setup, 'x');
    const identical =
      x.sources.every((s, i) => sameElement(s, y.sources[i]!)) && x.optics.every((o, i) => sameElement(o, y.optics[i]!));
    found = { y, x: identical ? y : x, identical };
    projectionMemo.set(setup, found);
  }
  return found;
}

/**
 * An ordinary single-plane setup for one plane, with the same ids. The y projection of a setup with
 * nothing per-plane is the setup itself; when the planes are identical, the x projection is the y one.
 */
export function projectToPlane(setup: Setup, plane: Plane): Setup {
  return projections(setup)[plane];
}

/** Whether both planes project to the same setup, so tracing one serves for both. */
export function planesIdentical(setup: Setup): boolean {
  return projections(setup).identical;
}

/** A field's value in one plane: linked sizes follow y, positions are 0 in x unless set. */
export function planeValue(item: Item, key: PlaneKey, plane: Plane): unknown {
  const bag = item as unknown as Bag;
  if (plane === 'y') return bag[key];
  const x = xOf(item) as Bag | undefined;
  if (x && key in x) return x[key];
  if (key === 'phase') return item.kind === 'slm' ? symmetricPhase(item.phase) : undefined;
  return isPosition(key) ? 0 : bag[key];
}

/** The item with one plane's value set. Setting y of a linked field moves both planes; setting x unlinks it. */
export function withPlaneValue<T extends Item>(item: T, key: PlaneKey, plane: Plane, value: unknown): T {
  if (plane === 'y') return { ...item, [key]: value };
  return { ...item, xPlane: { ...xOf(item), [key]: value } };
}

export function isLinked(item: Item, key: LinkableKey): boolean {
  const x = xOf(item);
  return !(x && key in x);
}

/** Gives x its own value, starting from y's. */
export function unlink<T extends Item>(item: T, key: LinkableKey): T {
  if (!isLinked(item, key)) return item;
  return { ...item, xPlane: { ...xOf(item), [key]: (item as unknown as Bag)[key] } };
}

/** Drops x's own value, so x takes y's again. */
export function relink<T extends Item>(item: T, key: LinkableKey): T {
  if (isLinked(item, key)) return item;
  const { [key]: _, ...rest } = xOf(item)!;
  const { xPlane: _x, ...bare } = item as Item & { xPlane?: XPlane };
  return (Object.keys(rest).length ? { ...bare, xPlane: rest } : bare) as T;
}
