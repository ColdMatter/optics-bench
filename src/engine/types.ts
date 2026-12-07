export interface GlassData {
  name: string; // catalogue name, e.g. "N-BK7"
  formula: 1 | 2 | 3 | 'constant'; // refractiveindex.info formula number
  coefficients: number[]; // as in the YAML, wavelengths in µm
  rangeUm: [number, number];
}

export type GlassLookup = (name: string) => GlassData | undefined;

export interface Ray {
  z: number;
  y: number;
  dz: number; // (dz, dy) is a unit vector; dz > 0 in normal use
  dy: number;
  wavelengthNm: number;
}

export interface SurfaceShape {
  curvature: number; // 1/mm; positive = centre of curvature at +z of the vertex
  conic: number;
  asphere: number[]; // [A4, A6, …]: sag += Σ A(2k+2) y^(2k+2)
  semiDiameterMm: number;
}

export type Id = string;

/** The two transverse planes: y (the side view, and the only plane before x was added) and x (the top view). */
export type Plane = 'x' | 'y';

/**
 * What differs in the x plane, under the same names as the y-plane fields.
 * - A size or power absent here equals its y value (linked).
 * - A position, direction or decentre absent here is 0 (`y` here is the source's height in x).
 * - An absent `phase` is `symmetricPhase` of the y phase (its lens terms).
 * In either plane, `focalLengthMm` or `diameterMm` = Infinity means none: no power, or open.
 */
export interface XPlane {
  y?: number;
  angleDeg?: number;
  decentreMm?: number;
  coneHalfAngleDeg?: number | 'fill';
  widthMm?: number;
  waistRadiusMm?: number;
  waistZ?: number;
  m2?: number;
  focalLengthMm?: number;
  apertureMm?: number;
  diameterMm?: number;
  phase?: PhaseTerm[];
}

interface SourceBase {
  id: Id;
  label: string;
  z: number;
  y: number;
  wavelengthsNm: number[];
  xPlane?: XPlane;
}
export interface PointSource extends SourceBase {
  kind: 'point';
  coneHalfAngleDeg: number | 'fill';
  rayCount: number;
}
export interface CollimatedSource extends SourceBase {
  kind: 'collimated';
  widthMm: number;
  angleDeg: number;
  rayCount: number;
}
export interface GaussianSource extends SourceBase {
  kind: 'gaussian';
  angleDeg: number;
  waistRadiusMm: number;
  waistZ: number;
  m2: number;
}
export type Source = PointSource | CollimatedSource | GaussianSource;

export interface PrescriptionSurface extends SurfaceShape {
  /** Half-width in the lens's local x, for a rectangular part; absent means `semiDiameterMm` (the local-y half-width). */
  semiDiameterXMm?: number;
  thicknessToNextMm: number;
  glassAfter: string | null; // null = air; last surface has thickness 0, glass null
}
export interface LensPrescription {
  partNumber: string;
  vendor: string;
  source: 'zmx' | 'drawing';
  sourceRef: string;
  surfaces: PrescriptionSurface[];
  /** The primary wavelength of the lens's Zemax file, which its quoted focal length refers to. */
  designWavelengthNm?: number;
  /** A cylinder: curved in its local y as the surfaces say, flat in its local x. */
  cylindrical?: true;
}

interface Placed {
  id: Id;
  label: string;
  z: number; // first vertex (lens) or plane
  decentreMm: number;
  /** In the y plane only. */
  tiltDeg: number;
  xPlane?: XPlane;
}
/**
 * A focus-tunable lens (e.g. Optotune EL-16-40-TC) is a catalogue lens with one adaptive surface whose
 * curvature is set within a range; the prescription holds the current curvature.
 */
export interface LensTuning {
  /** Index of the adaptive surface in `prescription.surfaces`, in stored (unflipped) order. */
  surface: number;
  /** Curvature (1/mm) at the ends of the nominal drive range. */
  curvatureRange: [number, number];
  /** Surfaces whose curvature follows the adaptive one (scale × its curvature), e.g. the back of a membrane. */
  linked?: { surface: number; scale: number }[];
}
export interface CatalogueLens extends Placed {
  kind: 'lens';
  prescription: LensPrescription;
  flipped: boolean;
  /** Rotation about the axis: absent means 0 (the lens's local y is the bench's y); 90 swaps local x and y. */
  rotationDeg?: 90;
  /** Present for a focus-tunable lens. */
  tuning?: LensTuning;
}
export interface IdealLens extends Placed {
  kind: 'ideal';
  focalLengthMm: number;
  apertureMm: number; // diameter
}
export type PhaseTerm =
  | { kind: 'fresnel'; focalLengthMm: number } // at design wavelength
  | { kind: 'blaze'; angleDeg: number } // deflection at design wavelength
  | { kind: 'polynomial'; coefficientsRad: number[] } // Σ a_k (y/R)^k, k = 1…, R = aperture/2
  | { kind: 'table'; yMm: number[]; phaseRad: number[] };
export interface Slm extends Placed {
  kind: 'slm';
  apertureMm: number;
  pixelPitchUm: number;
  designWavelengthNm: number;
  phase: PhaseTerm[];
}
export interface Aperture {
  kind: 'aperture';
  id: Id;
  label: string;
  z: number;
  decentreMm: number;
  diameterMm: number;
  xPlane?: XPlane;
}
export interface Screen {
  kind: 'screen';
  id: Id;
  label: string;
  z: number;
}
export type Optic = CatalogueLens | IdealLens | Slm | Aperture | Screen;

/** A dimension arrow between two elements on the bench, labelled with |Δz| between their `z` values. */
export interface Measurement {
  id: Id;
  a: Id;
  b: Id;
}

export interface Setup {
  /** In memory always 1; `serialiseSetup` writes 2 when there are measurements, so older builds refuse the file rather than drop them. */
  version: 1;
  sources: Source[];
  optics: Optic[];
  glasses: Record<string, GlassData>;
  /** Absent or empty when there are none. */
  measurements?: Measurement[];
}

export interface RayPath {
  wavelengthNm: number;
  points: [number, number][];
  blockedBy: Id | null;
  final: Ray | null; // ray leaving the last optic it met; null if blocked
  screenHits?: Record<Id, number>; // height at each screen passed; absent when none
}
export type TraceWarning =
  | { kind: 'overlap'; ids: [Id, Id] }
  | { kind: 'unknown-glass'; opticId: Id; glass: string }
  | { kind: 'glass-extrapolated'; glass: string; wavelengthNm: number }
  | { kind: 'slm-pitch-limit'; opticId: Id };
export interface SourceTrace {
  sourceId: Id;
  byWavelength: { wavelengthNm: number; rays: RayPath[] }[];
}
export interface SetupTrace {
  sources: SourceTrace[];
  warnings: TraceWarning[];
  endZ: number;
}

export type Abcd = [number, number, number, number]; // A, B (mm), C (1/mm), D
export interface Waist {
  afterOpticId: Id | null;
  z: number;
  radiusMm: number;
  collimated: boolean; // Rayleigh range > 1e5 mm; readouts then ignore z
}
export type GaussianWarning = { kind: 'clipped'; opticId: Id } | { kind: 'tilted'; opticId: Id };
export interface GaussianSegment {
  zStart: number;
  zEnd: number;
  qStart: { re: number; im: number };
  centre: [number, number][];
}
export interface GaussianTrace {
  sourceId: Id;
  wavelengthNm: number;
  m2: number;
  centre: RayPath;
  segments: GaussianSegment[];
  waists: Waist[];
  warnings: GaussianWarning[];
}
