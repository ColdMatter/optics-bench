import { makeGlassLookup } from '../engine/glass';
import { isLinked, planeValue, withPlaneValue, type LinkableKey, type PlaneKey } from '../engine/planes';
import { sortedByAxialStart } from '../engine/trace';
import { isTunable, lensPowerDpt, tuningWavelengthNm } from '../engine/tuning';
import type { Id, Optic, Plane, Setup, Source } from '../engine/types';
import type { ViewMode } from './bench/layout';
import { isGroupClick } from './bench/interact';
import { formatFull, formatShort, h, numberControl, textControl, type Control } from './controls';
import { isSource, kindNames, removeElement, updateElement } from './elements';
import type { ExportTables } from './export';
import { fieldsFor, NONE_MESSAGES, planeLabel } from './properties';
import { selectedIds, type AppState, type Store } from './store';

type Item = Source | Optic;

const shortKind: Record<Item['kind'], string> = {
  point: 'Point',
  collimated: 'Collimated',
  gaussian: 'Gaussian',
  lens: 'Lens',
  ideal: 'Ideal lens',
  slm: 'SLM',
  aperture: 'Aperture',
  screen: 'Screen',
};

interface Row {
  tr: HTMLTableRowElement;
  marker: HTMLElement;
  gap: HTMLElement;
  item: Item;
  refreshers: (() => void)[];
}

const shortOrNone = (v: number) => (v === Infinity ? 'none' : formatShort(v));

/** "2 / 0": a field's y and x values. */
const pairText = (item: Item, key: PlaneKey) => `${shortOrNone(planeValue(item, key, 'y') as number)} / ${shortOrNone(planeValue(item, key, 'x') as number)}`;

function partText(item: Item, glasses: Setup['glasses']): string {
  if (isSource(item)) return `${item.wavelengthsNm.join(', ')} nm`;
  if (item.kind === 'lens') {
    const part = item.flipped ? `${item.prescription.partNumber} (flipped)` : item.prescription.partNumber;
    if (!isTunable(item)) return part;
    const power = lensPowerDpt(item, tuningWavelengthNm(item), makeGlassLookup(glasses));
    return Number.isFinite(power) ? `${part} · ${power > 0 ? '+' : ''}${power.toFixed(2)} dpt` : part;
  }
  if (item.kind === 'aperture') return `⌀ ${isLinked(item, 'diameterMm') ? shortOrNone(item.diameterMm) : pairText(item, 'diameterMm')} mm`;
  return '—';
}

/** The position column's heading in each layout. */
const POSITION_HEADING: Record<ViewMode, string> = {
  y: 'y / decentre (mm)',
  x: 'x / decentre (mm)',
  stacked: 'Position y / x (mm)',
  split: 'Position y / x (mm)',
};

/** The elements table as text, in the table's order, at full precision. */
export function elementsExport(setup: Setup, warnings: Map<Id, string[]>): ExportTables {
  const ordered: Item[] = [...setup.sources, ...sortedByAxialStart(setup.optics)];
  const fullOrNone = (v: number) => (v === Infinity ? 'none' : formatFull(v));
  // A value per plane, "y / x", once x has its own; otherwise the one value, as before there were two planes.
  const planesText = (item: Item, key: PlaneKey) => {
    const y = planeValue(item, key, 'y') as number;
    const own = (item as { xPlane?: Record<string, unknown> }).xPlane;
    return own && key in own ? `${fullOrNone(y)} / ${fullOrNone(planeValue(item, key, 'x') as number)}` : fullOrNone(y);
  };
  const rows = ordered.map((item, i) => {
    const previous = ordered[i - 1];
    const part = item.kind === 'ideal' ? `f ${planesText(item, 'focalLengthMm')} mm` : partText(item, setup.glasses);
    const position: PlaneKey | null = isSource(item) ? 'y' : 'decentreMm' in item ? 'decentreMm' : null;
    return [
      shortKind[item.kind],
      item.label,
      formatFull(item.z),
      previous ? formatFull(item.z - previous.z) : '',
      part === '—' ? '' : part,
      position ? planesText(item, position) : '',
      (warnings.get(item.id) ?? []).join('; '),
    ];
  });
  const header = ['Type', 'Label', 'z (mm)', 'Δz (mm)', 'Part / f', 'y / decentre (mm)', 'Warnings'];
  return { tables: [{ header, rows }] };
}

export interface ElementsTable {
  render(state: AppState, warnings: Map<Id, string[]>): void;
}

/**
 * The elements table. In a single-plane view its position column edits that plane's value; with both planes
 * shown it reads "y / x". The ideal lens's f edits both planes while linked, and reads "y / x" once unlinked
 * unless a single-plane view says which.
 */
export function createElementsTable(container: HTMLElement, store: Store, viewMode: () => ViewMode = () => 'y'): ElementsTable {
  const positionHeading = h('th', { class: 'col-num' }, POSITION_HEADING.y);
  const body = h('tbody');
  const table = h(
    'table',
    { class: 'elements' },
    h(
      'thead',
      {},
      h(
        'tr',
        {},
        h('th', { class: 'col-mark', 'aria-label': 'Warnings' }),
        h('th', { class: 'col-type' }, 'Type'),
        h('th', { class: 'col-label' }, 'Label'),
        h('th', { class: 'col-num' }, 'z (mm)'),
        h('th', { class: 'col-gap', title: 'Distance in z from the element in the row above' }, 'Δz (mm)'),
        h('th', { class: 'col-part' }, 'Part / f'),
        positionHeading,
        h('th', { class: 'col-remove', 'aria-label': 'Remove' }),
      ),
    ),
    body,
  );
  container.replaceChildren(table);
  const rows = new Map<Id, Row>();
  let glasses: Setup['glasses'] = {};
  let lastSelected: Id | null = null;

  const setKey = (row: Row, key: string, label: string, value: unknown) =>
    store.apply(
      (s) => updateElement(s, row.item.id, (item) => ({ ...item, [key]: value }) as Item),
      `Set ${label} of ${row.item.label || kindNames[row.item.kind]}`,
    );

  /** The plane a cell edits now, or null when it shows both planes read-only. */
  function editPlane(item: Item, key: string, linkable: boolean): Plane | null {
    if (linkable && isLinked(item, key as LinkableKey)) return 'y';
    const mode = viewMode();
    return mode === 'y' || mode === 'x' ? mode : null;
  }

  function planeCell(row: Row, key: string, unit?: string): HTMLElement {
    const spec = fieldsFor(row.item).find((f) => f.key === key);
    if (!spec) return h('td', { class: 'num muted' }, '—');
    const linkable = spec.plane === 'linkable';
    const plane = () => editPlane(row.item, key, linkable) ?? 'y';
    const label = () => (linkable && isLinked(row.item, key as LinkableKey) ? spec.label : planeLabel(spec.label, plane()));
    const control: Control = numberControl({
      spec,
      className: 'cell num',
      format: formatShort,
      read: () => planeValue(row.item, key as PlaneKey, plane()) as number,
      commit: (v) =>
        store.apply(
          (s) => updateElement(s, row.item.id, (item) => withPlaneValue(item, key as PlaneKey, plane(), v)),
          `Set ${label()} of ${row.item.label || kindNames[row.item.kind]}`,
        ),
      ...(spec.noneAllowed
        ? {
            none: {
              otherIsNone: () => isLinked(row.item, key as LinkableKey) || planeValue(row.item, key as PlaneKey, plane() === 'y' ? 'x' : 'y') === Infinity,
              message: NONE_MESSAGES[key]!,
            },
          }
        : {}),
    });
    const both = h('span', { class: 'plane-pair' });
    row.refreshers.push(() => {
      const shown = editPlane(row.item, key, linkable) !== null;
      control.input.hidden = !shown;
      both.hidden = shown;
      both.textContent = pairText(row.item, key as PlaneKey);
      control.refresh();
    });
    return h(
      'td',
      { class: unit ? 'with-unit' : 'num' },
      h('div', { class: 'cell-wrap' }, control.input, both, unit && h('span', { class: 'unit' }, unit)),
      control.message,
    );
  }

  function numberCell(row: Row, key: string, unit?: string): HTMLElement {
    const spec = fieldsFor(row.item).find((f) => f.key === key);
    if (!spec) return h('td', { class: 'num muted' }, '—');
    const control: Control = numberControl({
      spec,
      className: 'cell num',
      format: formatShort,
      read: () => (row.item as unknown as Record<string, number>)[key]!,
      commit: (v) => setKey(row, key, spec.label, v),
    });
    row.refreshers.push(control.refresh);
    return h('td', { class: unit ? 'with-unit' : 'num' }, h('div', { class: 'cell-wrap' }, control.input, unit && h('span', { class: 'unit' }, unit)), control.message);
  }

  function createRow(item: Item): Row {
    const tr = h('tr', { 'data-id': item.id });
    const marker = h('span', { class: 'warn-mark', role: 'img' }, '⚠');
    const gap = h('td', { class: 'num muted gap' });
    const row: Row = { tr, marker, gap, item, refreshers: [] };

    const label = textControl({
      label: 'Label',
      className: 'cell text',
      read: () => row.item.label,
      commit: (v) => setKey(row, 'label', 'label', v),
    });
    row.refreshers.push(label.refresh);

    let part: HTMLElement;
    if (item.kind === 'ideal') part = planeCell(row, 'focalLengthMm', 'mm');
    else {
      const text = h('td', { class: 'part' });
      row.refreshers.push(() => {
        text.textContent = partText(row.item, glasses);
        text.title = text.textContent;
      });
      part = text;
    }
    const remove = h('button', { class: 'icon-btn remove', title: 'Remove', 'aria-label': 'Remove' }, '×');
    remove.addEventListener('click', (e) => {
      e.stopPropagation();
      store.apply((s) => removeElement(s, row.item.id), `Remove ${row.item.label || kindNames[row.item.kind]}`);
    });
    row.refreshers.push(() => remove.setAttribute('aria-label', `Remove ${row.item.label}`));

    tr.append(
      h('td', { class: 'col-mark' }, marker),
      h('td', { class: 'type' }, shortKind[item.kind]),
      h('td', {}, label.input, label.message),
      numberCell(row, 'z'),
      gap,
      part,
      planeCell(row, isSource(item) ? 'y' : 'decentreMm'),
      h('td', { class: 'col-remove' }, remove),
    );
    // Ctrl+Alt-click (⌘⌥) adds the row to the selection or takes it out (mousedown, so no input takes focus).
    let toggled = false;
    tr.addEventListener('mousedown', (e) => {
      toggled = e.button === 0 && isGroupClick(e);
      if (!toggled) return;
      e.preventDefault();
      store.toggleSelect(row.item.id);
    });
    tr.addEventListener('click', () => {
      if (toggled) toggled = false;
      else store.select(row.item.id);
    });
    // Tabbing or clicking into a row of a group keeps the group; the click that follows narrows it.
    tr.addEventListener('focusin', () => {
      if (!selectedIds(store.get()).includes(row.item.id)) store.select(row.item.id);
    });
    return row;
  }

  return {
    render(state, warnings) {
      const { setup, selectedId } = state;
      positionHeading.textContent = POSITION_HEADING[viewMode()];
      const selected = new Set(selectedIds(state));
      glasses = setup.glasses;
      const ordered: Item[] = [...setup.sources, ...sortedByAxialStart(setup.optics)];
      const seen = new Set<Id>();
      let previous: HTMLTableRowElement | null = null;
      let previousZ: number | null = null;
      for (const item of ordered) {
        seen.add(item.id);
        let row = rows.get(item.id);
        if (!row) {
          row = createRow(item);
          rows.set(item.id, row);
        }
        row.item = item;
        const expectedNext: ChildNode | null = previous ? previous.nextSibling : body.firstChild;
        if (expectedNext !== row.tr) body.insertBefore(row.tr, expectedNext);
        previous = row.tr;
        row.gap.textContent = previousZ === null ? '' : formatShort(item.z - previousZ);
        previousZ = item.z;

        for (const refresh of row.refreshers) refresh();
        const messages = warnings.get(item.id) ?? [];
        row.marker.hidden = messages.length === 0;
        row.marker.title = messages.join('\n');
        row.marker.setAttribute('aria-label', messages.join('; '));
        row.tr.classList.toggle('selected', selected.has(item.id));
        row.tr.setAttribute('aria-selected', String(selected.has(item.id)));
      }
      for (const [id, row] of rows) {
        if (!seen.has(id)) {
          row.tr.remove();
          rows.delete(id);
        }
      }
      const firstOptic = ordered.find((i) => !isSource(i));
      for (const [id, row] of rows) row.tr.classList.toggle('first-optic', id === firstOptic?.id && setup.sources.length > 0);
      if (selectedId !== lastSelected) {
        lastSelected = selectedId;
        if (selectedId) rows.get(selectedId)?.tr.scrollIntoView?.({ block: 'nearest' });
      }
    },
  };
}
