import { describe, expect, test } from 'vitest';
import { createStore, loadAutosave, readAutosave, selectedIds } from '../src/ui/store';
import type { Setup } from '../src/engine/types';

const initial: Setup = {
  version: 1,
  sources: [],
  optics: [{ kind: 'screen', id: 'sc', label: 'Screen', z: 100 }],
  glasses: {},
};
const moveScreen = (z: number) => (s: Setup): Setup => ({ ...s, optics: [{ kind: 'screen', id: 'sc', label: 'Screen', z }] });
const screenZ = (s: Setup) => s.optics[0]!.z;

class MemoryStorage implements Storage {
  private items = new Map<string, string>();
  get length() {
    return this.items.size;
  }
  clear() {
    this.items.clear();
  }
  getItem(key: string) {
    return this.items.get(key) ?? null;
  }
  key(index: number) {
    return [...this.items.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.items.delete(key);
  }
  setItem(key: string, value: string) {
    this.items.set(key, value);
  }
}

class ThrowingStorage extends MemoryStorage {
  override getItem(): string | null {
    throw new Error('denied');
  }
  override setItem(): void {
    throw new Error('quota');
  }
}

describe('history', () => {
  test('undo/redo', () => {
    const store = createStore(initial, null);
    store.apply(moveScreen(120), 'first');
    store.apply(moveScreen(140), 'second');
    store.undo();
    store.undo();
    expect(store.get().setup).toEqual(initial);
    expect(store.canUndo()).toBe(false);
    store.redo();
    expect(screenZ(store.get().setup)).toBe(120);
    expect(store.canRedo()).toBe(true);
  });

  test('coalesced drag is one step', () => {
    const store = createStore(initial, null);
    for (let i = 1; i <= 10; i++) store.apply(moveScreen(100 + i), 'drag', { coalesce: 'drag:sc' });
    expect(screenZ(store.get().setup)).toBe(110);
    store.undo();
    expect(store.get().setup).toEqual(initial);
  });

  test('selecting between drags of the same element splits them', () => {
    const store = createStore(initial, null);
    store.apply(moveScreen(110), 'drag', { coalesce: 'drag:sc' });
    store.select('sc');
    store.apply(moveScreen(120), 'drag', { coalesce: 'drag:sc' });
    store.undo();
    expect(screenZ(store.get().setup)).toBe(110);
  });

  test('a new edit clears the redo stack', () => {
    const store = createStore(initial, null);
    store.apply(moveScreen(120), 'first');
    store.undo();
    store.apply(moveScreen(130), 'other');
    expect(store.canRedo()).toBe(false);
  });

  test('selection is cleared when its element disappears', () => {
    const store = createStore(initial, null);
    store.select('sc');
    store.apply((s) => ({ ...s, optics: [] }), 'remove');
    expect(store.get().selectedId).toBeNull();
  });

  test('a selected measurement stays selected while it exists', () => {
    const measured: Setup = {
      ...initial,
      sources: [{ kind: 'point', id: 'p', label: 'P', z: 0, y: 0, wavelengthsNm: [780], coneHalfAngleDeg: 5, rayCount: 3 }],
      measurements: [{ id: 'm', a: 'p', b: 'sc' }],
    };
    const store = createStore(measured, null);
    store.select('m');
    store.apply(moveScreen(120), 'move');
    expect(store.get().selectedId).toBe('m');
    store.apply((s) => ({ ...s, measurements: [] }), 'remove');
    expect(store.get().selectedId).toBeNull();
  });

  describe('multiple selection', () => {
    const three: Setup = {
      ...initial,
      sources: [{ kind: 'point', id: 'p', label: 'P', z: 0, y: 0, wavelengthsNm: [780], coneHalfAngleDeg: 5, rayCount: 3 }],
      optics: [
        { kind: 'ideal', id: 'l', label: 'L', z: 50, decentreMm: 0, tiltDeg: 0, focalLengthMm: 50, apertureMm: 25 },
        { kind: 'screen', id: 'sc', label: 'Screen', z: 100 },
      ],
      measurements: [{ id: 'm', a: 'p', b: 'sc' }],
    };

    test('toggling adds elements as the primary and takes them out again', () => {
      const store = createStore(three, null);
      store.select('l');
      store.toggleSelect('sc');
      expect(selectedIds(store.get())).toEqual(['l', 'sc']);
      expect(store.get().selectedId).toBe('sc');
      store.toggleSelect('sc');
      expect(selectedIds(store.get())).toEqual(['l']);
      expect(store.get().selectedId).toBe('l');
      store.toggleSelect('l');
      expect(selectedIds(store.get())).toEqual([]);
      expect(store.get().selectedId).toBeNull();
    });

    test('taking out a non-primary element keeps the primary', () => {
      const store = createStore(three, null);
      store.select('p');
      store.toggleSelect('l');
      store.toggleSelect('p');
      expect(store.get().selectedId).toBe('l');
      store.toggleSelect('sc');
      store.toggleSelect('l');
      expect(store.get().selectedId).toBe('sc');
    });

    test('select replaces the group with one element', () => {
      const store = createStore(three, null);
      store.select('p');
      store.toggleSelect('l');
      store.select('l');
      expect(selectedIds(store.get())).toEqual(['l']);
      store.select(null);
      expect(selectedIds(store.get())).toEqual([]);
    });

    test('a measurement is never part of a group', () => {
      const store = createStore(three, null);
      store.select('m');
      store.toggleSelect('l');
      expect(selectedIds(store.get())).toEqual(['l']);
      store.toggleSelect('m');
      expect(selectedIds(store.get())).toEqual(['m']);
    });

    test('removed elements leave the group, and the primary moves on', () => {
      const store = createStore(three, null);
      store.select('p');
      store.toggleSelect('sc');
      store.apply((s) => ({ ...s, optics: s.optics.filter((o) => o.id !== 'sc'), measurements: [] }), 'remove');
      expect(selectedIds(store.get())).toEqual(['p']);
      expect(store.get().selectedId).toBe('p');
    });
  });

  test('subscribers hear changes until they unsubscribe', () => {
    const store = createStore(initial, null);
    let calls = 0;
    const unsubscribe = store.subscribe(() => calls++);
    store.apply(moveScreen(120), 'move');
    store.select('sc');
    unsubscribe();
    store.undo();
    expect(calls).toBe(2);
  });
});

describe('autosave', () => {
  test('autosave survives throwing storage', () => {
    const storage = new ThrowingStorage();
    expect(() => {
      const store = createStore(initial, storage);
      store.apply(moveScreen(120), 'move');
    }).not.toThrow();
    expect(loadAutosave(storage)).toBeNull();
  });

  test('autosave round trip', () => {
    const storage = new MemoryStorage();
    createStore(initial, storage);
    expect(loadAutosave(storage)).toEqual(initial);
  });

  test('autosave keeps x-plane values', () => {
    const storage = new MemoryStorage();
    const store = createStore(initial, storage);
    const slit = { kind: 'aperture' as const, id: 'a', label: 'Slit', z: 50, decentreMm: 0, diameterMm: 2, xPlane: { decentreMm: 0.4, diameterMm: Infinity } };
    store.apply((s) => ({ ...s, optics: [...s.optics, slit] }), 'add slit');
    expect(loadAutosave(storage)).toEqual(store.get().setup);
  });

  test('autosave follows edits and undo', () => {
    const storage = new MemoryStorage();
    const store = createStore(initial, storage);
    store.apply(moveScreen(120), 'move');
    expect(screenZ(loadAutosave(storage)!)).toBe(120);
    store.undo();
    expect(screenZ(loadAutosave(storage)!)).toBe(100);
  });

  test('a corrupt autosave is ignored, with the reason', () => {
    const storage = new MemoryStorage();
    storage.setItem('optics-sim/setup/v1', '{"version": 1, "sources": "nope"}');
    expect(loadAutosave(storage)).toBeNull();
    expect(readAutosave(storage)).toEqual({ error: 'sources: expected an array' });
  });

  test('nothing stored reads as null', () => expect(readAutosave(new MemoryStorage())).toBeNull());

  test('an unreadable autosave is backed up, not lost, when a store starts', () => {
    const storage = new MemoryStorage();
    const newer = '{"version": 2, "sources": []}';
    storage.setItem('optics-sim/setup/v1', newer);
    createStore(initial, storage);
    expect(storage.getItem('optics-sim/setup/v1/unreadable')).toBe(newer);
    expect(loadAutosave(storage)).toEqual(initial);
  });

  test('if the backup cannot be written the unreadable autosave is left alone', () => {
    class NoBackupStorage extends MemoryStorage {
      override setItem(key: string, value: string) {
        if (key.endsWith('/unreadable')) throw new Error('quota');
        super.setItem(key, value);
      }
    }
    const storage = new NoBackupStorage();
    storage.setItem('optics-sim/setup/v1', 'not json');
    const store = createStore(initial, storage);
    store.apply(moveScreen(120), 'move');
    expect(storage.getItem('optics-sim/setup/v1')).toBe('not json');
  });
});
