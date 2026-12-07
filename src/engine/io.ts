import type {
  Aperture,
  GlassData,
  Id,
  LensPrescription,
  LensTuning,
  Measurement,
  Optic,
  PhaseTerm,
  PrescriptionSurface,
  Setup,
  Source,
  XPlane,
} from './types';
import { LINKABLE_KEYS } from './planes';

export class SetupFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SetupFormatError';
  }
}

export function newId(): Id {
  return crypto.randomUUID().slice(0, 8);
}

/**
 * Highest file version `parseSetup` reads. Version 2 adds `measurements`, version 3 the x plane; a setup is
 * written at the lowest version that holds it, so older builds still open what they can read in full.
 */
export const MAX_FILE_VERSION = 3;

type Obj = Record<string, unknown>;

/** x-plane positions and the SLM phase, by in-memory key, as the file names them. */
const X_FILE_KEYS = { y: 'x', angleDeg: 'angleXDeg', decentreMm: 'decentreXMm', phase: 'phaseX' } as const;

/** Whether a prescription differs between the planes: cylindrical, or with a rectangular aperture. */
export const prescriptionHasTwoPlanes = (p: LensPrescription): boolean =>
  p.cylindrical === true || p.surfaces.some((t) => t.semiDiameterXMm !== undefined);

/** Whether the setup uses anything a version 1 or 2 file can't hold. */
export function needsTwoPlanes(setup: Setup): boolean {
  return [...setup.sources, ...setup.optics].some((e) => {
    const bag = e as unknown as Obj;
    if (bag.xPlane && Object.keys(bag.xPlane).length) return true;
    if (bag.focalLengthMm === Infinity || bag.diameterMm === Infinity) return true;
    if (e.kind !== 'lens') return false;
    return e.rotationDeg !== undefined || prescriptionHasTwoPlanes(e.prescription);
  });
}

const fileNumber = (v: unknown) => (v === Infinity ? null : v);

function elementToFile(e: Source | Optic): Obj {
  const { xPlane, ...rest } = e as unknown as Obj & { xPlane?: XPlane };
  const out: Obj = { ...rest };
  for (const key of LINKABLE_KEYS) {
    if (!(key in out)) continue;
    out[key] = xPlane && key in xPlane ? { x: fileNumber(xPlane[key]), y: fileNumber(out[key]) } : fileNumber(out[key]);
  }
  for (const [key, fileKey] of Object.entries(X_FILE_KEYS)) {
    if (xPlane && key in xPlane) out[fileKey] = xPlane[key as keyof XPlane];
  }
  return out;
}

export function serialiseSetup(setup: Setup): string {
  const { measurements, sources, optics, ...rest } = setup;
  const version = needsTwoPlanes(setup) ? 3 : measurements?.length ? 2 : 1;
  const out = {
    ...rest,
    version,
    sources: sources.map(elementToFile),
    optics: optics.map(elementToFile),
    ...(measurements?.length ? { measurements } : {}),
  };
  return JSON.stringify(out, null, 2);
}

const fail = (path: string, expected: string): never => {
  throw new SetupFormatError(`${path}: ${expected}`);
};
const at = (path: string, key: string) => (path ? `${path}.${key}` : key);

function obj(v: unknown, path: string): Obj {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) fail(path || 'document', 'expected an object');
  return v as Obj;
}
function arr(v: unknown, path: string): unknown[] {
  if (!Array.isArray(v)) fail(path, 'expected an array');
  return v as unknown[];
}
function num(v: unknown, path: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) fail(path, 'expected a finite number');
  return v as number;
}
function numWhere(v: unknown, path: string, ok: (n: number) => boolean, expected: string): number {
  const n = num(v, path);
  if (!ok(n)) fail(path, `expected ${expected}`);
  return n;
}

/** Range rules for finite numbers in a setup, shared with the UI's field validation. */
export interface NumberRule {
  ok: (n: number) => boolean;
  expected: string;
}
export const numberRules = {
  finite: { ok: () => true, expected: 'a finite number' },
  positive: { ok: (n) => n > 0, expected: 'a number greater than zero' },
  nonNegative: { ok: (n) => n >= 0, expected: 'a number of at least zero' },
  nonZero: { ok: (n) => n !== 0, expected: 'a non-zero number' },
  tilt: { ok: (n) => Math.abs(n) < 90, expected: 'an angle strictly between -90 and 90' },
  cone: { ok: (n) => n > 0 && n < 90, expected: 'an angle between 0 and 90' },
  count: { ok: (n) => Number.isInteger(n) && n >= 1, expected: 'an integer of at least 1' },
  m2: { ok: (n) => n >= 1, expected: 'a number of at least 1' },
} satisfies Record<string, NumberRule>;

const byRule = (rule: NumberRule) => (v: unknown, path: string) => numWhere(v, path, rule.ok, rule.expected);
const positive = byRule(numberRules.positive);
const nonNegative = byRule(numberRules.nonNegative);
const nonZero = byRule(numberRules.nonZero);
function str(v: unknown, path: string): string {
  if (typeof v !== 'string') fail(path, 'expected a string');
  return v as string;
}
function nonEmptyStr(v: unknown, path: string): string {
  if (typeof v !== 'string' || v === '') fail(path, 'expected a non-empty string');
  return v as string;
}
function numArr(v: unknown, path: string, minLength = 0): number[] {
  const a = arr(v, path);
  if (a.length < minLength) fail(path, `expected at least ${minLength} number${minLength === 1 ? '' : 's'}`);
  a.forEach((x, i) => num(x, `${path}[${i}]`));
  return a as number[];
}
function oneOf<T extends string>(v: unknown, path: string, options: readonly T[]): T {
  if (!options.includes(v as T)) fail(path, `expected one of ${options.map((o) => `"${o}"`).join(', ')}, got ${JSON.stringify(v)}`);
  return v as T;
}

/**
 * A linkable field: a value for both planes, or `{ x, y }`. Where `none` is given, null means none
 * (Infinity in memory) and `none` is the message when neither plane has a finite value.
 */
function linkable<T = number>(o: Obj, key: string, path: string, read: (v: unknown, path: string) => T, none?: string): { y: T; x?: T } {
  const p = at(path, key);
  const v = o[key];
  const one = (u: unknown, pp: string): T => (u === null && none ? (Infinity as T) : read(u, pp));
  if (typeof v === 'object' && v !== null && !Array.isArray(v)) {
    const both = v as Obj;
    const y = one(both.y, `${p}.y`);
    const x = one(both.x, `${p}.x`);
    if (none && y === Infinity && x === Infinity) fail(p, none);
    return { y, x };
  }
  if (v === null && none) fail(p, none);
  return { y: read(v, p) };
}

/** Builds `xPlane` from the linkable values read and the file's x fields; undefined when nothing differs. */
function xPlaneOf(o: Obj, path: string, linked: Record<string, { x?: unknown }>, readPhase?: (v: unknown, path: string) => PhaseTerm[]): { xPlane?: XPlane } {
  const x: Obj = {};
  for (const [key, value] of Object.entries(linked)) if (value.x !== undefined) x[key] = value.x;
  if ('y' in o && o.x !== undefined) x.y = num(o.x, at(path, 'x'));
  if ('angleDeg' in o && o.angleXDeg !== undefined) x.angleDeg = num(o.angleXDeg, at(path, 'angleXDeg'));
  if ('decentreMm' in o && o.decentreXMm !== undefined) x.decentreMm = num(o.decentreXMm, at(path, 'decentreXMm'));
  if (readPhase && o.phaseX !== undefined) x.phase = readPhase(o.phaseX, at(path, 'phaseX'));
  return Object.keys(x).length ? { xPlane: x as XPlane } : {};
}

function readPlaced(o: Obj, path: string) {
  return {
    id: nonEmptyStr(o.id, at(path, 'id')),
    label: str(o.label, at(path, 'label')),
    z: num(o.z, at(path, 'z')),
    decentreMm: num(o.decentreMm, at(path, 'decentreMm')),
    tiltDeg: byRule(numberRules.tilt)(o.tiltDeg, at(path, 'tiltDeg')),
  };
}

function readSource(v: unknown, path: string): Source {
  const o = obj(v, path);
  const kind = oneOf(o.kind, at(path, 'kind'), ['point', 'collimated', 'gaussian'] as const);
  const base = {
    id: nonEmptyStr(o.id, at(path, 'id')),
    label: str(o.label, at(path, 'label')),
    z: num(o.z, at(path, 'z')),
    y: num(o.y, at(path, 'y')),
    wavelengthsNm: numArr(o.wavelengthsNm, at(path, 'wavelengthsNm'), 1),
  };
  base.wavelengthsNm.forEach((w, i) => positive(w, `${at(path, 'wavelengthsNm')}[${i}]`));
  const rayCount = () => byRule(numberRules.count)(o.rayCount, at(path, 'rayCount'));
  if (kind === 'point') {
    const readCone = (cone: unknown, p: string): number | 'fill' =>
      cone === 'fill' ? 'fill' : numWhere(cone, p, numberRules.cone.ok, `"fill" or ${numberRules.cone.expected}`);
    const cone = linkable(o, 'coneHalfAngleDeg', path, readCone);
    return { ...base, kind, coneHalfAngleDeg: cone.y, rayCount: rayCount(), ...xPlaneOf(o, path, { coneHalfAngleDeg: cone }) };
  }
  if (kind === 'collimated') {
    const width = linkable(o, 'widthMm', path, nonNegative);
    return {
      ...base,
      kind,
      widthMm: width.y,
      angleDeg: num(o.angleDeg, at(path, 'angleDeg')),
      rayCount: rayCount(),
      ...xPlaneOf(o, path, { widthMm: width }),
    };
  }
  const waistRadiusMm = linkable(o, 'waistRadiusMm', path, positive);
  const waistZ = linkable(o, 'waistZ', path, num);
  const m2 = linkable(o, 'm2', path, byRule(numberRules.m2));
  return {
    ...base,
    kind,
    angleDeg: num(o.angleDeg, at(path, 'angleDeg')),
    waistRadiusMm: waistRadiusMm.y,
    waistZ: waistZ.y,
    m2: m2.y,
    ...xPlaneOf(o, path, { waistRadiusMm, waistZ, m2 }),
  };
}

function readSurface(v: unknown, path: string, last: boolean): PrescriptionSurface {
  const o = obj(v, path);
  let glassAfter: string | null;
  if (o.glassAfter === null) glassAfter = null;
  else if (last) return fail(at(path, 'glassAfter'), 'expected null on the last surface');
  else glassAfter = nonEmptyStr(o.glassAfter, at(path, 'glassAfter'));
  return {
    curvature: num(o.curvature, at(path, 'curvature')),
    conic: num(o.conic, at(path, 'conic')),
    asphere: numArr(o.asphere, at(path, 'asphere')),
    semiDiameterMm: positive(o.semiDiameterMm, at(path, 'semiDiameterMm')),
    ...(o.semiDiameterXMm === undefined ? {} : { semiDiameterXMm: positive(o.semiDiameterXMm, at(path, 'semiDiameterXMm')) }),
    thicknessToNextMm: nonNegative(o.thicknessToNextMm, at(path, 'thicknessToNextMm')),
    glassAfter,
  };
}

export function readPrescription(v: unknown, path: string): LensPrescription {
  const o = obj(v, path);
  const surfacesPath = at(path, 'surfaces');
  const surfaces = arr(o.surfaces, surfacesPath);
  if (surfaces.length < 2) fail(surfacesPath, 'expected at least 2 surfaces');
  const design = o.designWavelengthNm === undefined ? {} : { designWavelengthNm: positive(o.designWavelengthNm, at(path, 'designWavelengthNm')) };
  if (o.cylindrical !== undefined && o.cylindrical !== true) fail(at(path, 'cylindrical'), 'expected true, or no field');
  return {
    ...design,
    ...(o.cylindrical === true ? { cylindrical: true as const } : {}),
    partNumber: nonEmptyStr(o.partNumber, at(path, 'partNumber')),
    vendor: str(o.vendor, at(path, 'vendor')),
    source: oneOf(o.source, at(path, 'source'), ['zmx', 'drawing'] as const),
    sourceRef: str(o.sourceRef, at(path, 'sourceRef')),
    surfaces: surfaces.map((s, i) => readSurface(s, `${surfacesPath}[${i}]`, i === surfaces.length - 1)),
  };
}

function readTuning(v: unknown, path: string, prescription: LensPrescription): LensTuning {
  const o = obj(v, path);
  const lastSurface = prescription.surfaces.length - 1;
  const surface = numWhere(o.surface, at(path, 'surface'), (n) => Number.isInteger(n) && n >= 0 && n <= lastSurface, `an integer from 0 to ${lastSurface}`);
  const rangePath = at(path, 'curvatureRange');
  const range = numArr(o.curvatureRange, rangePath);
  if (range.length !== 2 || !(range[0]! < range[1]!)) fail(rangePath, 'expected [min, max] with min < max');
  const tuning: LensTuning = { surface, curvatureRange: [range[0]!, range[1]!] };
  if (o.linked === undefined) return tuning;
  const linkedPath = at(path, 'linked');
  const linked = arr(o.linked, linkedPath).map((l, i) => {
    const lp = `${linkedPath}[${i}]`;
    const lo = obj(l, lp);
    return {
      surface: numWhere(lo.surface, at(lp, 'surface'), (n) => Number.isInteger(n) && n >= 0 && n <= lastSurface && n !== surface, `an integer from 0 to ${lastSurface}, not the adaptive surface`),
      scale: num(lo.scale, at(lp, 'scale')),
    };
  });
  return { ...tuning, linked };
}

function readPhaseTerm(v: unknown, path: string): PhaseTerm {
  const o = obj(v, path);
  const kind = oneOf(o.kind, at(path, 'kind'), ['fresnel', 'blaze', 'polynomial', 'table'] as const);
  if (kind === 'fresnel') return { kind, focalLengthMm: nonZero(o.focalLengthMm, at(path, 'focalLengthMm')) };
  if (kind === 'blaze') return { kind, angleDeg: num(o.angleDeg, at(path, 'angleDeg')) };
  if (kind === 'polynomial') return { kind, coefficientsRad: numArr(o.coefficientsRad, at(path, 'coefficientsRad')) };
  const yMm = numArr(o.yMm, at(path, 'yMm'), 2);
  if (yMm.some((y, i) => i > 0 && y <= (yMm[i - 1] as number))) fail(at(path, 'yMm'), 'expected strictly increasing values');
  const phaseRad = numArr(o.phaseRad, at(path, 'phaseRad'));
  if (phaseRad.length !== yMm.length) fail(at(path, 'phaseRad'), `expected ${yMm.length} values to match yMm`);
  return { kind, yMm, phaseRad };
}

function readOptic(v: unknown, path: string): Optic {
  const o = obj(v, path);
  const kind = oneOf(o.kind, at(path, 'kind'), ['lens', 'ideal', 'slm', 'aperture', 'screen'] as const);
  if (kind === 'screen') {
    return { kind, id: nonEmptyStr(o.id, at(path, 'id')), label: str(o.label, at(path, 'label')), z: num(o.z, at(path, 'z')) };
  }
  if (kind === 'aperture') {
    const diameter = linkable(o, 'diameterMm', path, positive, 'expected a finite diameter in at least one plane');
    const aperture: Aperture = {
      kind,
      id: nonEmptyStr(o.id, at(path, 'id')),
      label: str(o.label, at(path, 'label')),
      z: num(o.z, at(path, 'z')),
      decentreMm: num(o.decentreMm, at(path, 'decentreMm')),
      diameterMm: diameter.y,
      ...xPlaneOf(o, path, { diameterMm: diameter }),
    };
    return aperture;
  }
  const placed = readPlaced(o, path);
  if (kind === 'lens') {
    if (typeof o.flipped !== 'boolean') fail(at(path, 'flipped'), 'expected true or false');
    const rotation = o.rotationDeg === undefined ? 0 : o.rotationDeg;
    if (rotation !== 0 && rotation !== 90) fail(at(path, 'rotationDeg'), 'expected 0 or 90');
    const prescription = readPrescription(o.prescription, at(path, 'prescription'));
    return {
      ...placed,
      kind,
      prescription,
      flipped: o.flipped as boolean,
      ...(rotation === 90 ? { rotationDeg: 90 as const } : {}),
      ...(o.tuning === undefined ? {} : { tuning: readTuning(o.tuning, at(path, 'tuning'), prescription) }),
      ...xPlaneOf(o, path, {}),
    };
  }
  if (kind === 'ideal') {
    const focal = linkable(o, 'focalLengthMm', path, nonZero, 'expected power in at least one plane');
    const aperture = linkable(o, 'apertureMm', path, positive);
    return {
      ...placed,
      kind,
      focalLengthMm: focal.y,
      apertureMm: aperture.y,
      ...xPlaneOf(o, path, { focalLengthMm: focal, apertureMm: aperture }),
    };
  }
  const readPhase = (v: unknown, p: string) => arr(v, p).map((t, i) => readPhaseTerm(t, `${p}[${i}]`));
  const aperture = linkable(o, 'apertureMm', path, positive);
  return {
    ...placed,
    kind,
    apertureMm: aperture.y,
    pixelPitchUm: positive(o.pixelPitchUm, at(path, 'pixelPitchUm')),
    designWavelengthNm: positive(o.designWavelengthNm, at(path, 'designWavelengthNm')),
    phase: readPhase(o.phase, at(path, 'phase')),
    ...xPlaneOf(o, path, { apertureMm: aperture }, readPhase),
  };
}

function readGlass(v: unknown, path: string): GlassData {
  const o = obj(v, path);
  const formula = o.formula;
  if (formula !== 1 && formula !== 2 && formula !== 3 && formula !== 'constant') {
    fail(at(path, 'formula'), `expected 1, 2, 3 or "constant", got ${JSON.stringify(formula)}`);
  }
  const rangePath = at(path, 'rangeUm');
  const range = numArr(o.rangeUm, rangePath);
  if (range.length !== 2) fail(rangePath, 'expected two numbers');
  return {
    name: str(o.name, at(path, 'name')),
    formula: formula as GlassData['formula'],
    coefficients: numArr(o.coefficients, at(path, 'coefficients'), 1),
    rangeUm: [range[0] as number, range[1] as number],
  };
}

function readMeasurement(v: unknown, path: string, elementIds: Set<Id>): Measurement {
  const o = obj(v, path);
  const end = (key: 'a' | 'b') => {
    const id = nonEmptyStr(o[key], at(path, key));
    if (!elementIds.has(id)) fail(at(path, key), `no source or optic has id "${id}"`);
    return id;
  };
  const a = end('a');
  const b = end('b');
  if (a === b) fail(at(path, 'b'), 'expected a different element from a');
  return { id: nonEmptyStr(o.id, at(path, 'id')), a, b };
}

export function parseSetup(text: string): Setup {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch (e) {
    throw new SetupFormatError(`not valid JSON: ${(e as Error).message}`);
  }
  const root = obj(doc, '');
  if (typeof root.version === 'number' && root.version > MAX_FILE_VERSION) {
    throw new SetupFormatError(`version: ${root.version} was made by a newer version of this simulator`);
  }
  if (root.version !== 1 && root.version !== 2 && root.version !== 3) fail('version', 'expected 1, 2 or 3');
  const sources = arr(root.sources, 'sources').map((s, i) => readSource(s, `sources[${i}]`));
  const optics = arr(root.optics, 'optics').map((o, i) => readOptic(o, `optics[${i}]`));
  const glassObj = obj(root.glasses, 'glasses');
  const glasses: Record<string, GlassData> = {};
  for (const [name, g] of Object.entries(glassObj)) glasses[name] = readGlass(g, `glasses[${JSON.stringify(name)}]`);

  const seen = new Set<Id>();
  const claim = (id: Id, path: string) => {
    if (seen.has(id)) fail(path, `duplicate id "${id}"`);
    seen.add(id);
  };
  sources.forEach((s, i) => claim(s.id, `sources[${i}].id`));
  optics.forEach((o, i) => claim(o.id, `optics[${i}].id`));
  const elementIds = new Set(seen);
  const measurements = root.measurements === undefined ? [] : arr(root.measurements, 'measurements').map((m, i) => readMeasurement(m, `measurements[${i}]`, elementIds));
  measurements.forEach((m, i) => claim(m.id, `measurements[${i}].id`));
  return measurements.length ? { version: 1, sources, optics, glasses, measurements } : { version: 1, sources, optics, glasses };
}
