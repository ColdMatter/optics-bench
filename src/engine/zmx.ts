import type { LensPrescription, PrescriptionSurface } from './types';

export class ZmxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ZmxError';
  }
}

export function decodeZmx(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes.subarray(2));
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return new TextDecoder('latin1').decode(bytes);
  }
}

const UNIT_SCALE_MM: Record<string, number> = { MM: 1, CM: 10, IN: 25.4, METER: 1000, M: 1000 };
const SUPPORTED_TYPES = new Set(['STANDARD', 'EVENASPH', 'TOROIDAL']);

interface RawSurface {
  index: number;
  type: string;
  curvature: number;
  thickness: number;
  glass: string | null;
  semiDiameter: number;
  conic: number;
  parms: Map<number, number>;
  xdat: Map<number, number>;
  /** SQAP: rectangular aperture half-widths [x, y]. */
  rect: [number, number] | null;
  /** A curvature pickup solve: curvature = scale × that surface's + offset. */
  pickup: { from: number; scale: number; offset: number } | null;
}

/** Zemax solve type 4 on CURV: pick up the curvature of another surface. */
const PICKUP_SOLVE = '4';

function number(value: string | undefined, keyword: string, surface: number): number {
  const x = value === 'INFINITY' ? Infinity : Number(value);
  if (value === undefined || Number.isNaN(x)) throw new ZmxError(`surface ${surface}: unreadable ${keyword} value "${value ?? ''}"`);
  return x;
}

/** Sequential lens data from a Zemax .zmx: the surfaces from the first glass to the air surface after the last. */
export function parseZmx(text: string, vendor = '', fileName?: string): LensPrescription {
  let partNumber = fileName?.replace(/\.zmx$/i, '') ?? '';
  let scale = 1;
  const surfaces: RawSurface[] = [];
  // Wavelengths in µm by number (WAVM n λ weight, or the older WAVL λ1 λ2 …) and the primary one.
  const wavelengthsUm = new Map<number, number>();
  let primary = 1;

  for (const line of text.split(/\r?\n/)) {
    const [keyword, ...args] = line.trim().split(/\s+/);
    const current = surfaces.at(-1);
    switch (keyword) {
      case 'MODE':
        if (args[0] !== 'SEQ') throw new ZmxError(`not a sequential file (MODE ${args[0] ?? ''})`);
        break;
      case 'NAME':
        if (args[0]) partNumber = args[0];
        break;
      case 'WAVM':
        wavelengthsUm.set(Number(args[0]), Number(args[1]));
        break;
      case 'WAVL':
        args.forEach((w, i) => wavelengthsUm.set(i + 1, Number(w)));
        break;
      case 'PWAV':
        primary = Number(args[0]);
        break;
      case 'UNIT': {
        const unit = args[0] ?? '';
        if (!(unit in UNIT_SCALE_MM)) throw new ZmxError(`unknown lens unit "${unit}"`);
        scale = UNIT_SCALE_MM[unit]!;
        break;
      }
      case 'SURF':
        surfaces.push({
          index: Number(args[0]),
          type: 'STANDARD',
          curvature: 0,
          thickness: 0,
          glass: null,
          semiDiameter: 0,
          conic: 0,
          parms: new Map(),
          xdat: new Map(),
          rect: null,
          pickup: null,
        });
        break;
    }
    if (!current || keyword === 'SURF') continue;
    switch (keyword) {
      case 'TYPE':
        current.type = args[0] ?? '';
        break;
      case 'CURV':
        current.curvature = number(args[0], 'CURV', current.index);
        if (args[1] === PICKUP_SOLVE) {
          current.pickup = {
            from: number(args[2], 'CURV pickup surface', current.index),
            scale: args[3] === undefined ? 1 : number(args[3], 'CURV pickup scale', current.index),
            offset: args[4] === undefined ? 0 : number(args[4], 'CURV pickup offset', current.index),
          };
        }
        break;
      case 'DISZ':
        current.thickness = number(args[0], 'DISZ', current.index);
        break;
      case 'GLAS':
        current.glass = args[0] ?? null;
        break;
      case 'DIAM':
        current.semiDiameter = number(args[0], 'DIAM', current.index);
        break;
      case 'CONI':
        current.conic = number(args[0], 'CONI', current.index);
        break;
      case 'PARM':
        current.parms.set(Number(args[0]), number(args[1], 'PARM', current.index));
        break;
      case 'XDAT':
        current.xdat.set(Number(args[0]), number(args[1], 'XDAT', current.index));
        break;
      case 'SQAP':
        current.rect = [number(args[0], 'SQAP', current.index), number(args[1], 'SQAP', current.index)];
        break;
    }
  }

  for (const s of surfaces) {
    if (s.type === 'COORDBRK') throw new ZmxError(`surface ${s.index}: coordinate break (TYPE COORDBRK) not supported`);
    if (!SUPPORTED_TYPES.has(s.type)) throw new ZmxError(`surface ${s.index}: surface type ${s.type} not supported`);
    if (s.glass?.toUpperCase() === 'MIRROR') throw new ZmxError(`surface ${s.index}: mirror surface (GLAS MIRROR) not supported`);
    if (s.glass?.startsWith('___BLANK')) throw new ZmxError(`surface ${s.index}: model glass (index and Abbe number) not supported`);
    if (s.type === 'TOROIDAL') {
      // Zemax's toroid: PARM 1 is the radius of rotation (0 means flat in x), PARM 2… multiply y², y⁴, …,
      // and XDAT 1 counts Zernike terms. Only cylinders (flat in x, no Zernike terms) are supported.
      if ((s.parms.get(1) ?? 0) !== 0) throw new ZmxError(`surface ${s.index}: toroidal surface curved in x (radius of rotation) not supported`);
      if ((s.xdat.get(1) ?? 0) !== 0) throw new ZmxError(`surface ${s.index}: toroidal Zernike terms not supported`);
      if ((s.parms.get(2) ?? 0) !== 0) throw new ZmxError(`surface ${s.index}: toroidal y² term (PARM 2) not supported`);
    }
  }

  resolvePickups(surfaces);

  const glassy = surfaces.flatMap((s, i) => (s.glass ? [i] : []));
  if (glassy.length === 0) throw new ZmxError('no glass surfaces: the file holds no lens');
  const first = glassy[0]!;
  const last = glassy.at(-1)! + 1;
  if (last >= surfaces.length) throw new ZmxError('the file ends inside glass');

  const inLens = surfaces.slice(first, last + 1);
  const cylindrical = inLens.some((s) => s.type === 'TOROIDAL');
  if (cylindrical) {
    const curved = inLens.find((s) => s.type !== 'TOROIDAL' && (s.curvature !== 0 || (s.type === 'EVENASPH' && asphereTerms(s, scale).length > 0)));
    if (curved) throw new ZmxError(`surface ${curved.index}: curved spherical surface in a cylindrical lens not supported`);
  }
  const lensSurfaces = inLens.map((s, i, all): PrescriptionSurface => {
    const isLast = i === all.length - 1;
    if (!isLast && !Number.isFinite(s.thickness)) throw new ZmxError(`surface ${s.index}: infinite thickness inside the lens`);
    return {
      curvature: s.curvature / scale,
      conic: s.conic,
      asphere: s.type === 'EVENASPH' ? asphereTerms(s, scale) : s.type === 'TOROIDAL' ? toroidalTerms(s, scale) : [],
      semiDiameterMm: (s.rect ? s.rect[1] : s.semiDiameter) * scale,
      ...(s.rect ? { semiDiameterXMm: s.rect[0] * scale } : {}),
      thicknessToNextMm: isLast ? 0 : s.thickness * scale,
      glassAfter: isLast ? null : s.glass,
    };
  });

  // A cylindrical part is one rectangle: where its faces' files disagree on the x half-width (Thorlabs'
  // LJ1054L1 gives 14 and 25.5 mm), the smallest is its clear aperture, so every face takes that.
  // Only faces with an x half-width of their own (SQAP) say anything about the rectangle's length.
  const xWidths = lensSurfaces.flatMap((t) => (t.semiDiameterXMm === undefined ? [] : [t.semiDiameterXMm]));
  if (cylindrical && new Set(xWidths).size > 1) {
    const narrowest = Math.min(...xWidths);
    for (const t of lensSurfaces) t.semiDiameterXMm = narrowest;
  }

  const lens: LensPrescription = {
    partNumber,
    vendor,
    source: 'zmx',
    sourceRef: fileName ?? '',
    ...(cylindrical ? { cylindrical: true as const } : {}),
    surfaces: lensSurfaces,
  };
  const designUm = wavelengthsUm.get(primary);
  if (designUm !== undefined && Number.isFinite(designUm) && designUm > 0) lens.designWavelengthNm = Math.round(designUm * 1e6) / 1e3;
  return lens;
}

/** Applies curvature pickups in surface order, so a chain of pickups resolves too. */
function resolvePickups(surfaces: RawSurface[]): void {
  const byIndex = new Map(surfaces.map((s) => [s.index, s]));
  for (const s of surfaces) {
    if (!s.pickup) continue;
    const source = byIndex.get(s.pickup.from);
    if (!source || source === s) throw new ZmxError(`surface ${s.index}: curvature pickup from missing surface ${s.pickup.from}`);
    s.curvature = s.pickup.scale * source.curvature + s.pickup.offset;
  }
}

// PARM k of an even asphere multiplies r^(2k); its length unit scales as L^(1-2k).
function asphereTerms(s: RawSurface, scale: number): number[] {
  if ((s.parms.get(1) ?? 0) !== 0) throw new ZmxError(`surface ${s.index}: even asphere r² term (PARM 1) not supported`);
  const terms: number[] = [];
  for (let k = 2; k <= 8; k++) terms.push((s.parms.get(k) ?? 0) * scale ** (1 - 2 * k));
  while (terms.length > 0 && terms.at(-1) === 0) terms.pop();
  return terms;
}

// A toroid's PARM k (k ≥ 3) multiplies y^(2k-2); its length unit scales as L^(1-2(k-1)).
function toroidalTerms(s: RawSurface, scale: number): number[] {
  const terms: number[] = [];
  for (let k = 3; k <= 8; k++) terms.push((s.parms.get(k) ?? 0) * scale ** (1 - 2 * (k - 1)));
  while (terms.length > 0 && terms.at(-1) === 0) terms.pop();
  return terms;
}
