// How the bench canvas shows the two planes: one plane, both stacked on one z axis, or both about one axis.
import type { Plane } from '../../engine/types';
import { resize, type View } from './view';

/** 'y' is Side · y, 'x' is Top · x; 'stacked' puts y above x; 'split' draws y above the axis and x below it. */
export type ViewMode = 'y' | 'x' | 'stacked' | 'split';
export const VIEW_MODES: readonly ViewMode[] = ['y', 'x', 'stacked', 'split'];
export const VIEW_MODE_KEY = 'optics-sim/view-mode';

const defaultStorage = (): Storage | null => {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
};

export function readViewMode(storage: Storage | null = defaultStorage()): ViewMode {
  try {
    const saved = storage?.getItem(VIEW_MODE_KEY);
    return VIEW_MODES.includes(saved as ViewMode) ? (saved as ViewMode) : 'y';
  } catch {
    return 'y';
  }
}

export function saveViewMode(mode: ViewMode, storage: Storage | null = defaultStorage()): void {
  try {
    storage?.setItem(VIEW_MODE_KEY, mode);
  } catch {
    // A full or blocked storage only costs remembering the layout.
  }
}

/** One band of the canvas: what it shows, its view (sized to the band) and where it starts, in CSS pixels. */
export interface Strip {
  plane: Plane | 'split';
  view: View;
  topPx: number;
}

/** The view with a different z range, keeping its transverse range and size. */
export function withZRange(view: View, zMin: number, zMax: number): View {
  return { ...view, zMin, zMax };
}

const sized = (v: View, widthPx: number, heightPx: number) =>
  v.widthPx === widthPx && v.heightPx === heightPx ? v : resize(v, widthPx, heightPx);

/** The strips a layout draws, from each plane's view. Stacked strips share y's z range. */
export function stripsFor(mode: ViewMode, views: Record<Plane, View>, widthPx: number, heightPx: number): Strip[] {
  switch (mode) {
    case 'y':
    case 'x':
      return [{ plane: mode, view: sized(views[mode], widthPx, heightPx), topPx: 0 }];
    case 'split':
      return [{ plane: 'split', view: sized(views.y, widthPx, heightPx), topPx: 0 }];
    case 'stacked': {
      const half = Math.max(1, Math.floor(heightPx / 2));
      const y = sized(views.y, widthPx, half);
      const x = withZRange(sized(views.x, widthPx, half), y.zMin, y.zMax);
      return [
        { plane: 'y', view: y, topPx: 0 },
        { plane: 'x', view: x, topPx: half },
      ];
    }
  }
}

/** The strip under a canvas height; above or below them all, the nearest. */
export function stripAt(strips: Strip[], py: number): Strip {
  return strips.find((s) => py < s.topPx + s.view.heightPx) ?? strips[strips.length - 1]!;
}

/** The views after one plane's view changes: the other plane takes its z range and keeps its own across. */
export function withView(views: Record<Plane, View>, plane: Plane, next: View): Record<Plane, View> {
  const other: Plane = plane === 'y' ? 'x' : 'y';
  return { [plane]: next, [other]: withZRange(views[other], next.zMin, next.zMax) } as Record<Plane, View>;
}
