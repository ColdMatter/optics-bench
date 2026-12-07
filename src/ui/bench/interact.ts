import { radiusAt } from '../../engine/gaussian';
import { opticExtent } from '../../engine/optic';
import { planeValue, projectToPlane, withPlaneValue } from '../../engine/planes';
import type { GaussianTrace, Id, Optic, Plane, Setup, Source } from '../../engine/types';
import { isTyping } from '../controls';
import {
  addMeasurement,
  findElement,
  findMeasurement,
  isSource,
  kindNames,
  measurementName,
  removeElement,
  removeMeasurement,
  updateElement,
} from '../elements';
import { selectedIds, type AppState, type Store } from '../store';
import { apertureJawsPx, collimatedBarPx, lensPolygons, measurementMarks, planeEnds } from './draw';
import type { Strip } from './layout';
import { pan, pxPerMmY, pxPerMmZ, toScreen, toWorld, zoomAbout, type View } from './view';

type Pt = [number, number];

const HIT_PX = 6;
const SOURCE_HIT_PX = 9;
const CLICK_SLOP_PX = 3;
const WHEEL_ZOOM_PER_PX = 0.0015;
const WHEEL_LINE_PX = 16;

function segmentDistance(p: Pt, a: Pt, b: Pt): number {
  const [dx, dy] = [b[0] - a[0], b[1] - a[1]];
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.min(Math.max(((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2, 0), 1);
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

function inside(p: Pt, poly: Pt[]): boolean {
  let hit = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i]!;
    const [xj, yj] = poly[j]!;
    if (yi > p[1] !== yj > p[1] && p[0] < ((xj - xi) * (p[1] - yi)) / (yj - yi) + xi) hit = !hit;
  }
  return hit;
}

function polygonDistance(p: Pt, poly: Pt[]): number {
  if (inside(p, poly)) return 0;
  let best = Infinity;
  for (let i = 0; i < poly.length; i++) best = Math.min(best, segmentDistance(p, poly[i]!, poly[(i + 1) % poly.length]!));
  return best;
}

/** Screen distance from p to an element, and how close counts as a hit. */
function distanceTo(view: View, item: Source | Optic, p: Pt): [number, number] {
  const px = (pts: Pt[]) => pts.map(([z, y]) => toScreen(view, z, y));
  switch (item.kind) {
    case 'lens':
      return [Math.min(...lensPolygons(item).map((poly) => polygonDistance(p, px(poly)))), HIT_PX];
    case 'ideal':
    case 'slm': {
      const [a, b] = px(planeEnds(item, item.apertureMm / 2));
      return [segmentDistance(p, a!, b!), HIT_PX];
    }
    case 'aperture':
      return [Math.min(...apertureJawsPx(view, item).map(([a, b]) => segmentDistance(p, a, b))), HIT_PX];
    case 'screen':
      return [Math.abs(p[0] - toScreen(view, item.z, 0)[0]), HIT_PX];
    case 'collimated': {
      const [a, b] = collimatedBarPx(view, item);
      return [segmentDistance(p, a, b), HIT_PX];
    }
    case 'point':
    case 'gaussian': {
      const [x, y] = toScreen(view, item.z, item.y);
      return [Math.hypot(p[0] - x, p[1] - y), SOURCE_HIT_PX];
    }
  }
}

/** The element nearest to (px, py) within its hit distance, or null. */
export function hitTest(view: View, setup: Setup, px: number, py: number): Id | null {
  let best: Id | null = null;
  let bestDistance = Infinity;
  for (const item of [...setup.sources, ...setup.optics]) {
    const [d, limit] = distanceTo(view, item, [px, py]);
    if (d <= limit && d < bestDistance) {
      best = item.id;
      bestDistance = d;
    }
  }
  return best;
}

const MEASURE_HIT_PX = 5;

/** The measurement arrow at (px, py), and whether the point is on its label rather than its line. */
export function hitMeasurement(view: View, setup: Setup, px: number, py: number): { id: Id; onLabel: boolean } | null {
  let lineHit: Id | null = null;
  for (const mark of measurementMarks(view, setup)) {
    const { x, y, w, h } = mark.label;
    if (px >= x && px <= x + w && py >= y && py <= y + h) return { id: mark.measurement.id, onLabel: true };
    const [lo, hi] = [Math.min(mark.x1, mark.x2), Math.max(mark.x1, mark.x2)];
    if (lineHit === null && px >= lo - MEASURE_HIT_PX && px <= hi + MEASURE_HIT_PX && Math.abs(py - mark.y) <= MEASURE_HIT_PX) {
      lineHit = mark.measurement.id;
    }
  }
  return lineHit === null ? null : { id: lineHit, onLabel: false };
}

/** What a click at (px, py) picks: a measurement's label, else an element, else a measurement's line. */
export function pick(view: View, setup: Setup, px: number, py: number): { kind: 'element' | 'measurement'; id: Id } | null {
  const measurement = hitMeasurement(view, setup, px, py);
  if (measurement?.onLabel) return { kind: 'measurement', id: measurement.id };
  const element = hitTest(view, setup, px, py);
  if (element) return { kind: 'element', id: element };
  return measurement && { kind: 'measurement', id: measurement.id };
}

export interface BenchHover {
  /** Canvas pixels. */
  px: number;
  py: number;
  z: number;
  /** The transverse position in `plane`. */
  y: number;
  id: Id | null;
  plane: Plane;
}

export interface BenchHooks {
  onHover?(hover: BenchHover | null): void;
  onFit?(): void;
}

const OFF_AXIS_NOTE = 'Tangential (meridional) rays only — sagittal focus not computed';

function formatMm(mm: number): string {
  return Math.abs(mm) < 1 ? `${(mm * 1e3).toPrecision(3)} µm` : `${mm.toPrecision(4)} mm`;
}

/**
 * Tooltip lines at a bench point: the position, then w(z) of each Gaussian beam that reaches z. `state` and
 * `gaussians` are the plane hovered in; `other` is the other plane's beams when the planes differ, and then
 * each line gives both, y first.
 */
export function hoverLines(
  state: AppState,
  gaussians: GaussianTrace[],
  z: number,
  y: number,
  plane: Plane = 'y',
  other: GaussianTrace[] = [],
): string[] {
  const fixed = (v: number, digits: number) => (Math.abs(v) < 0.5 * 10 ** -digits ? 0 : v).toFixed(digits);
  const lines = [`z ${fixed(z, 2)} mm   ${plane} ${fixed(y, 3)} mm`];
  let offAxis = false;
  for (const g of gaussians) {
    const w = radiusAt(g, z);
    if (w === null || !Number.isFinite(w)) continue;
    const twin = other.find((o) => o.sourceId === g.sourceId && o.wavelengthNm === g.wavelengthNm);
    const wOther = twin ? radiusAt(twin, z) : null;
    const source = findElement(state.setup, g.sourceId);
    if (source?.kind === 'gaussian' && (source.y !== 0 || source.angleDeg !== 0)) offAxis = true;
    const passed = g.warnings.filter((wn) => {
      const optic = state.setup.optics.find((o) => o.id === wn.opticId);
      return optic !== undefined && opticExtent(optic)[0] <= z;
    });
    const reasons = [...new Set(passed.map((wn) => wn.kind))].join(', ');
    const shown = (v: number | null) => (v === null || !Number.isFinite(v) ? 'blocked' : formatMm(v));
    const widths = twin
      ? plane === 'y'
        ? `w_y = ${formatMm(w)}, w_x = ${shown(wOther)}`
        : `w_y = ${shown(wOther)}, w_x = ${formatMm(w)}`
      : `w = ${formatMm(w)}`;
    lines.push(`${source?.label || 'Gaussian'} ${g.wavelengthNm} nm: ${widths}${reasons ? ` (unreliable: ${reasons})` : ''}`);
  }
  if (offAxis) lines.push(OFF_AXIS_NOTE);
  return lines;
}

/** Rounds a dragged coordinate to a step just below the size of one pixel, so values stay readable. */
function roundToPixel(value: number, mmPerPx: number): number {
  const decimals = Math.max(0, -Math.floor(Math.log10(mmPerPx)));
  return Number(value.toFixed(Math.min(decimals, 6)));
}

interface Drag {
  kind: 'element';
  id: Id;
  axis: 'z' | 'y';
  startPx: number;
  startPy: number;
  start: Source | Optic;
  /** Every element the drag moves, as it was when the drag began; `start` is one of them. */
  group: (Source | Optic)[];
  /** A plain click on one element of a group: select just it on release, unless the pointer moves first. */
  narrowOnClick: boolean;
  key: string;
  /** Shift-click from this selected element: measure to `id` on release, unless the pointer moves first. */
  measureFrom: Id | null;
}
interface Pan {
  kind: 'pan';
  lastPx: number;
  lastPy: number;
  moved: boolean;
  downPx: number;
  downPy: number;
}

/** The element moved along z, or across in one plane (a source's height, an optic's decentre). */
export function moved(item: Source | Optic, axis: 'z' | 'y', value: number, start: Source | Optic, plane: Plane = 'y'): Source | Optic {
  if (axis === 'z') {
    if (item.kind === 'gaussian' && start.kind === 'gaussian') {
      // The waist moves with the source in each plane; an x waist of its own moves too.
      const shift = value - start.z;
      const x = start.xPlane?.waistZ;
      const xPlane = x === undefined ? item.xPlane : { ...item.xPlane, waistZ: x + shift };
      return { ...item, z: value, waistZ: start.waistZ + shift, ...(xPlane ? { xPlane } : {}) };
    }
    return { ...item, z: value };
  }
  if (item.kind === 'screen') return item;
  return withPlaneValue(item, isSource(item) ? 'y' : 'decentreMm', plane, value);
}

/** Ctrl+Alt (⌘⌥ on a Mac) with a click: add an element to the selection, or take it out. */
export function isGroupClick(e: { ctrlKey: boolean; metaKey: boolean; altKey: boolean }): boolean {
  return (e.ctrlKey || e.metaKey) && e.altKey;
}

/** An element's transverse position in one plane, or null for a screen. */
function heightOf(item: Source | Optic, plane: Plane = 'y'): number | null {
  if (item.kind === 'screen') return null;
  return planeValue(item, isSource(item) ? 'y' : 'decentreMm', plane) as number;
}

/** How the bench canvas is divided, for routing pointer events. */
export interface BenchLayout {
  /** The strip under a canvas height (CSS pixels from the top). */
  stripAt(py: number): Strip;
  /** Replaces one plane's view; a change in z carries to the other plane too. */
  setView(plane: Plane, view: View): void;
}

export function attachBenchInteraction(canvas: HTMLCanvasElement, store: Store, layout: BenchLayout, hooks: BenchHooks = {}): void {
  let gesture: ((Drag | Pan) & { plane: Plane; topPx: number; mirrorAxisPx: number | null }) | null = null;
  let gestureCount = 0;

  /**
   * The strip under a canvas point, the plane there, the point's height in that strip's own pixels (in the
   * split view's lower half, reflected about the axis, where x is drawn mirrored), and the setup as the plane
   * sees it. `mirrorAxisPx` is that axis, or null.
   */
  const at = (px: number, pyCanvas: number) => {
    const strip = layout.stripAt(pyCanvas);
    const raw = pyCanvas - strip.topPx;
    const axis = strip.plane === 'split' ? toScreen(strip.view, 0, 0)[1] : null;
    const mirrorAxisPx = axis !== null && raw > axis ? axis : null;
    const plane: Plane = strip.plane === 'split' ? (mirrorAxisPx === null ? 'y' : 'x') : strip.plane;
    const py = mirrorAxisPx === null ? raw : 2 * mirrorAxisPx - raw;
    return { strip, plane, view: strip.view, py, mirrorAxisPx, shown: projectToPlane(store.get().setup, plane) };
  };
  const local = (e: { clientX: number; clientY: number }): Pt => {
    const rect = canvas.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  };
  /** The current view of the strip that starts at topPx. */
  const stripView = (topPx: number): View => layout.stripAt(topPx).view;
  const reportHover = (px: number, pyCanvas: number, id: Id | null) => {
    const { view, py, plane } = at(px, pyCanvas);
    const [z, y] = toWorld(view, px, py);
    hooks.onHover?.({ px, py: pyCanvas, z, y, id, plane });
  };

  canvas.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const [px, pyCanvas] = local(e);
    const { view, py, plane, shown, strip, mirrorAxisPx } = at(px, pyCanvas);
    const { setup, selectedId } = store.get();
    const picked = pick(view, shown, px, py);
    if (picked?.kind === 'measurement') {
      store.select(picked.id);
      e.preventDefault();
      return;
    }
    const id = picked?.id ?? null;
    canvas.setPointerCapture?.(e.pointerId);
    const where = { plane, topPx: strip.topPx, mirrorAxisPx };
    if (id && isGroupClick(e)) {
      // Ctrl+Alt-click (⌘⌥ on a Mac) adds an element to the selection or takes it out. It never drags,
      // so it can't be mistaken for Alt-drag; a plain drag of any selected element then moves the group.
      store.toggleSelect(id);
      gesture = null;
      e.preventDefault();
      return;
    }
    if (id) {
      // Grabbing any member of a group drags the whole group (Shift then snaps it, rather than measuring).
      const inGroup = selectedIds(store.get()).length > 1 && selectedIds(store.get()).includes(id);
      const measureFrom =
        !inGroup && e.shiftKey && !e.altKey && selectedId !== id && findElement(setup, selectedId) ? selectedId : null;
      if (!measureFrom && !inGroup) store.select(id);
      const start = findElement(setup, id)!;
      const group = measureFrom
        ? [start]
        : selectedIds(store.get())
            .map((g) => findElement(setup, g))
            .filter((g): g is Source | Optic => !!g);
      const axis = e.altKey ? 'y' : 'z';
      gesture = {
        kind: 'element',
        id,
        axis,
        startPx: px,
        startPy: py,
        start,
        group,
        narrowOnClick: inGroup && !measureFrom,
        key: `drag:${id}:${++gestureCount}`,
        measureFrom,
        ...where,
      };
      canvas.style.cursor = axis === 'y' && heightOf(start, plane) === null ? 'not-allowed' : 'grabbing';
    } else {
      // A pan works in the strip's own pixels, unreflected: the whole view moves with the pointer.
      const rawPy = pyCanvas - strip.topPx;
      gesture = { kind: 'pan', lastPx: px, lastPy: rawPy, downPx: px, downPy: rawPy, moved: false, ...where };
    }
    e.preventDefault();
  });

  canvas.addEventListener('pointermove', (e) => {
    const [px, pyCanvas] = local(e);
    if (gesture) {
      // A gesture stays in the strip it started in, wherever the pointer goes.
      const view = stripView(gesture.topPx);
      const raw = pyCanvas - gesture.topPx;
      const py = gesture.kind === 'element' && gesture.mirrorAxisPx !== null ? 2 * gesture.mirrorAxisPx - raw : raw;
      if (gesture.kind === 'pan') {
        if (!gesture.moved && Math.hypot(px - gesture.downPx, py - gesture.downPy) <= CLICK_SLOP_PX) return;
        gesture.moved = true;
        canvas.style.cursor = 'move';
        layout.setView(layout.stripAt(gesture.topPx).plane === 'x' ? 'x' : 'y', pan(view, px - gesture.lastPx, py - gesture.lastPy));
        gesture.lastPx = px;
        gesture.lastPy = py;
        reportHover(px, pyCanvas, null);
        return;
      }
      const drag = gesture;
      const current = findElement(store.get().setup, drag.id);
      if (!current) return;
      if (drag.measureFrom) {
        // Shift-drag still moves (snapping to whole mm) once the pointer leaves the click slop.
        if (Math.hypot(px - drag.startPx, py - drag.startPy) <= CLICK_SLOP_PX) return;
        drag.measureFrom = null;
        store.select(drag.id);
      }
      if (drag.narrowOnClick && Math.hypot(px - drag.startPx, py - drag.startPy) <= CLICK_SLOP_PX) return;
      drag.narrowOnClick = false;
      // The grabbed element follows the pointer (snapped or rounded); the rest of the group moves by the same step.
      const positionOf = (item: Source | Optic) => (drag.axis === 'z' ? item.z : heightOf(item, drag.plane));
      const startValue = positionOf(drag.start);
      if (startValue === null) return;
      let value: number;
      if (drag.axis === 'z') {
        const raw = startValue + (px - drag.startPx) / pxPerMmZ(view);
        value = e.shiftKey ? Math.round(raw) : roundToPixel(raw, 1 / pxPerMmZ(view));
      } else {
        value = roundToPixel(startValue - (py - drag.startPy) / pxPerMmY(view), 1 / pxPerMmY(view));
      }
      if (!Number.isFinite(value) || value === positionOf(current)) return;
      // The grabbed element follows the pointer; the rest of the group moves by the same step,
      // keeping their spacings. toFixed(9) strips floating-point noise, not their own offsets.
      const delta = value - startValue;
      const label = drag.group.length > 1 ? `Move ${drag.group.length} elements` : `Move ${current.label || kindNames[current.kind]}`;
      store.apply(
        (s) =>
          drag.group.reduce((acc, start) => {
            const from = positionOf(start);
            if (from === null) return acc; // a screen has no height to move
            const to = start.id === drag.id ? value : Number((from + delta).toFixed(9));
            return updateElement(acc, start.id, (item) => moved(item, drag.axis, to, start, drag.plane));
          }, s),
        label,
        { coalesce: drag.key },
      );
      reportHover(px, pyCanvas, drag.id);
      return;
    }
    const { view, py, shown } = at(px, pyCanvas);
    const picked = pick(view, shown, px, py);
    canvas.style.cursor = picked?.kind === 'measurement' ? 'pointer' : picked ? 'grab' : '';
    reportHover(px, pyCanvas, picked?.kind === 'element' ? picked.id : null);
  });

  const end = (e: PointerEvent) => {
    if (!gesture) return;
    const [px, pyCanvas] = local(e);
    if (gesture.kind === 'pan' && !gesture.moved && e.type === 'pointerup' && !isGroupClick(e)) store.select(null);
    if (gesture.kind === 'element' && gesture.narrowOnClick && e.type === 'pointerup') store.select(gesture.id);
    if (gesture.kind === 'element' && gesture.measureFrom && e.type === 'pointerup') {
      const [from, to] = [gesture.measureFrom, gesture.id];
      store.apply(
        (s) => addMeasurement(s, from, to),
        `Measure ${measurementName(store.get().setup, { id: '', a: from, b: to })}`,
      );
    }
    gesture = null;
    canvas.releasePointerCapture?.(e.pointerId);
    const { view, py, shown } = at(px, pyCanvas);
    const picked = pick(view, shown, px, py);
    canvas.style.cursor = picked?.kind === 'measurement' ? 'pointer' : picked ? 'grab' : '';
    reportHover(px, pyCanvas, picked?.kind === 'element' ? picked.id : null);
  };
  canvas.addEventListener('pointerup', end);
  canvas.addEventListener('pointercancel', end);
  canvas.addEventListener('pointerleave', () => {
    if (!gesture) hooks.onHover?.(null);
  });

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const [px, pyCanvas] = local(e);
      const { view, strip } = at(px, pyCanvas);
      // Browsers turn Shift+wheel into horizontal scrolling.
      const delta = (e.deltaY || e.deltaX) * (e.deltaMode === 1 ? WHEEL_LINE_PX : 1);
      // A split strip's view is y's; it zooms about the pointer as drawn, unreflected.
      const viewPlane: Plane = strip.plane === 'x' ? 'x' : 'y';
      const zoomed = zoomAbout(view, px, pyCanvas - strip.topPx, Math.exp(-delta * WHEEL_ZOOM_PER_PX), e.shiftKey ? 'y' : 'both');
      layout.setView(viewPlane, zoomed);
      const after = at(px, pyCanvas);
      reportHover(px, pyCanvas, hitTest(after.view, after.shown, px, after.py));
    },
    { passive: false },
  );

  canvas.addEventListener('dblclick', (e) => {
    const [px, pyCanvas] = local(e);
    const { view, py, shown } = at(px, pyCanvas);
    if (!pick(view, shown, px, py)) hooks.onFit?.();
  });

  window.addEventListener('keydown', (e) => {
    if ((e.key !== 'Delete' && e.key !== 'Backspace') || e.ctrlKey || e.metaKey || e.altKey) return;
    if (isTyping(e.target) || document.querySelector('dialog[open]')) return;
    const { setup, selectedId } = store.get();
    const measurement = findMeasurement(setup, selectedId);
    if (measurement) {
      e.preventDefault();
      store.apply((s) => removeMeasurement(s, measurement.id), `Remove measurement ${measurementName(setup, measurement)}`);
      return;
    }
    const items = selectedIds(store.get())
      .map((id) => findElement(setup, id))
      .filter((item): item is Source | Optic => !!item);
    if (items.length === 0) return;
    e.preventDefault();
    const label = items.length > 1 ? `Remove ${items.length} elements` : `Remove ${items[0]!.label || kindNames[items[0]!.kind]}`;
    store.apply((s) => items.reduce((acc, item) => removeElement(acc, item.id), s), label);
  });
}
