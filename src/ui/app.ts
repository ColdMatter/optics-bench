import { traceGaussians } from '../engine/gaussian';
import { parseSetup, serialiseSetup } from '../engine/io';
import { traceSetup } from '../engine/trace';
import type { GaussianTrace, Setup, SetupTrace } from '../engine/types';
import { drawBench } from './bench/draw';
import { attachBenchInteraction, hoverLines, type BenchHover } from './bench/interact';
import { fitAll, resize as resizeView, type View } from './bench/view';
import { h, isTyping, pickFile } from './controls';
import { examples } from './examples';
import { insertElement, kindNames, newOptic, newSource, warningsByElement, type OpticKind, type SourceKind } from './elements';
import { benchPng, benchSvg, copyText, toCsv, toMarkdown, type ExportTables } from './export';
import { createPropertiesPanel } from './properties';
import { readoutsExport } from './readouts';
import type { AppState, Store } from './store';
import { createElementsTable, elementsExport } from './table';

export interface ViewToggles {
  showRays: boolean;
  showGaussian: boolean;
}

export interface TraceResults {
  trace: SetupTrace;
  gaussians: GaussianTrace[];
}

export interface Frame extends TraceResults {
  state: AppState;
  toggles: ViewToggles;
}

/** What later panels plug into. */
export interface App {
  store: Store;
  benchCanvas: HTMLCanvasElement;
  readoutsEl: HTMLElement;
  solverEl: HTMLElement;
  toggles(): ViewToggles;
  onTogglesChange(fn: (t: ViewToggles) => void): () => void;
  /** The trace of the current setup, computed once per setup. */
  results(): TraceResults;
  /** Called at most once per animation frame after the store, the toggles or the bench size change. */
  onFrame(fn: (frame: Frame) => void): () => void;
  requestFrame(): void;
  /** Replaces what "Add optic ▸ Catalogue lens…" does (by default it adds an AC254-100-B). */
  /** Opens the lens catalogue, filtered to `vendor` when given. */
  setCatalogueAction(action: (vendor?: string) => void): void;
}

const SAVE_NAME = 'optics-setup.json';
const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
const shortcut = (key: string, shift = false) => (isMac ? `${shift ? '⇧' : ''}⌘${key}` : `Ctrl+${shift ? 'Shift+' : ''}${key}`);

function computeResults(setup: Setup): TraceResults {
  const trace = traceSetup(setup);
  return { trace, gaussians: traceGaussians(setup, trace.endZ) };
}

interface MenuItem {
  label: string;
  action: () => void;
}

function menuButton(label: string, items: MenuItem[]): HTMLElement {
  const button = h('button', { class: 'menu-button', 'aria-haspopup': 'menu', 'aria-expanded': 'false' }, label, h('span', { class: 'caret' }, '▾'));
  const list = h('div', { class: 'menu', role: 'menu' });
  list.hidden = true;
  const wrapper = h('div', { class: 'menu-wrap' }, button, list);
  const close = () => {
    list.hidden = true;
    button.setAttribute('aria-expanded', 'false');
  };
  for (const item of items) {
    const entry = h('button', { role: 'menuitem' }, item.label);
    entry.addEventListener('click', () => {
      close();
      item.action();
    });
    list.append(entry);
  }
  button.addEventListener('click', () => {
    const opening = list.hidden;
    list.hidden = !opening;
    button.setAttribute('aria-expanded', String(opening));
    if (opening) (list.firstElementChild as HTMLElement | null)?.focus();
  });
  document.addEventListener('pointerdown', (e) => {
    if (!wrapper.contains(e.target as Node)) close();
  });
  wrapper.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && !list.hidden) {
      close();
      button.focus();
    }
  });
  return wrapper;
}

export function showMessage(title: string, message: string): void {
  const ok = h('button', { class: 'primary', value: 'ok' }, 'OK');
  const dialog = h('dialog', { class: 'message' }, h('h3', {}, title), h('p', {}, message), h('form', { method: 'dialog' }, ok));
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}

interface WritableFile {
  write(data: Blob | string): Promise<void>;
  close(): Promise<void>;
}
interface SaveHandle {
  name: string;
  createWritable(): Promise<WritableFile>;
}
type SaveFilePicker = (options: {
  suggestedName: string;
  types: { description: string; accept: Record<string, string[]> }[];
}) => Promise<SaveHandle>;

/** The browser's native save dialog (Chrome and Edge); Firefox and Safari don't have one. */
const nativeSavePicker = (): SaveFilePicker | undefined =>
  (window as unknown as { showSaveFilePicker?: SaveFilePicker }).showSaveFilePicker?.bind(window);

/** What is being saved: the dialog title, the file type and its extension (with the dot). */
interface FileKind {
  title: string;
  description: string;
  mime: string;
  ext: string;
}

const SETUP_FILE: FileKind = { title: 'Save setup as', description: 'Optics setup', mime: 'application/json', ext: '.json' };
const SVG_FILE: FileKind = { title: 'Export image as', description: 'SVG image', mime: 'image/svg+xml', ext: '.svg' };
const PNG_FILE: FileKind = { title: 'Export image as', description: 'PNG image', mime: 'image/png', ext: '.png' };
const CSV_FILE: FileKind = { title: 'Export table as', description: 'CSV table', mime: 'text/csv', ext: '.csv' };

const withExtension = (name: string, ext: string) => (name.toLowerCase().endsWith(ext) ? name : `${name}${ext}`);

/** Asks for a file name in the page; null if cancelled. */
function askFileName(suggested: string, kind: FileKind): Promise<string | null> {
  const input = h('input', { type: 'text', class: 'save-name', required: true, 'aria-label': 'File name', autocomplete: 'off', spellcheck: 'false' });
  input.value = suggested;
  const cancel = h('button', { type: 'button' }, 'Cancel');
  const save = h('button', { class: 'primary', value: 'save' }, 'Save');
  const dialog = h(
    'dialog',
    { class: 'message' },
    h('h3', {}, kind.title),
    h('form', { method: 'dialog' }, input, h('div', { class: 'buttons' }, cancel, save)),
  );
  cancel.addEventListener('click', () => dialog.close('cancel'));
  document.body.append(dialog);
  dialog.showModal();
  input.setSelectionRange(0, suggested.toLowerCase().endsWith(kind.ext) ? suggested.length - kind.ext.length : suggested.length);
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => {
      dialog.remove();
      resolve(dialog.returnValue === 'save' ? withExtension(input.value.trim(), kind.ext) : null);
    });
  });
}

function download(name: string, data: Blob): void {
  const url = URL.createObjectURL(data);
  const a = h('a', { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Saves through the browser's save dialog where there is one, otherwise asks for a name and
 * downloads. Returns the name saved under, or null if cancelled or failed (after saying why).
 */
async function saveFile(suggestedName: string, data: Blob | string, kind: FileKind): Promise<string | null> {
  const picker = nativeSavePicker();
  if (picker) {
    let handle: SaveHandle | null = null;
    try {
      handle = await picker({ suggestedName, types: [{ description: kind.description, accept: { [kind.mime]: [kind.ext] } }] });
    } catch (e) {
      if ((e as Error).name === 'AbortError') return null;
    }
    if (handle) {
      try {
        const writable = await handle.createWritable();
        await writable.write(data);
        await writable.close();
        return handle.name;
      } catch (e) {
        showMessage(`Could not save ${handle.name}`, (e as Error).message);
        return null;
      }
    }
  }
  const name = await askFileName(suggestedName, kind);
  if (name === null) return null;
  download(name, typeof data === 'string' ? new Blob([data], { type: kind.mime }) : data);
  return name;
}

/** A small button that copies `text()` and says so on itself for a moment. */
function copyButton(what: string, text: () => string): HTMLButtonElement {
  const button = h('button', { class: 'panel-action', title: `Copy the ${what} as Markdown tables` }, 'Copy');
  let reset: ReturnType<typeof setTimeout> | undefined;
  button.addEventListener('click', async (e) => {
    e.stopPropagation();
    const markdown = text();
    const ok = markdown.trim() !== '' && (await copyText(markdown));
    button.textContent = markdown.trim() === '' ? 'Nothing to copy' : ok ? 'Copied' : 'Copy failed';
    clearTimeout(reset);
    reset = setTimeout(() => (button.textContent = 'Copy'), 1500);
  });
  return button;
}

export function createApp(root: HTMLElement, store: Store): App {
  let toggles: ViewToggles = { showRays: true, showGaussian: true };
  const toggleListeners = new Set<(t: ViewToggles) => void>();
  const frameListeners = new Set<(f: Frame) => void>();
  let catalogueAction = (_vendor?: string) => insertElement(store, newOptic('lens', store.get()));

  let resultsFor: Setup | null = null;
  let cached: TraceResults = { trace: { sources: [], warnings: [], endZ: 0 }, gaussians: [] };
  const results = (): TraceResults => {
    const { setup } = store.get();
    if (setup !== resultsFor) {
      resultsFor = setup;
      try {
        cached = computeResults(setup);
      } catch (e) {
        console.error('Tracing failed', e);
        cached = { trace: { sources: [], warnings: [], endZ: 0 }, gaussians: [] };
      }
    }
    return cached;
  };

  // Toolbar
  const addSource = (kind: SourceKind) => insertElement(store, newSource(kind, store.get()));
  const addOptic = (kind: OpticKind) => insertElement(store, newOptic(kind, store.get()));
  const sourceMenu = menuButton(
    'Add source',
    (['point', 'collimated', 'gaussian'] as const).map((kind) => ({ label: kindNames[kind], action: () => addSource(kind) })),
  );
  const opticMenu = menuButton('Add optic', [
    { label: 'Catalogue lens…', action: () => catalogueAction() },
    { label: 'Optotune tunable lens…', action: () => catalogueAction('Optotune') },
    ...(['ideal', 'slm', 'aperture', 'screen'] as const).map((kind) => ({ label: kindNames[kind], action: () => addOptic(kind) })),
  ]);

  // The name Save suggests: the last file opened or saved.
  let fileName = SAVE_NAME;
  const openSetup = (text: string, name: string) => {
    let setup: Setup;
    try {
      setup = parseSetup(text);
    } catch (e) {
      showMessage(`Could not open ${name}`, (e as Error).message);
      return;
    }
    fileName = name;
    store.apply(() => setup, `Open ${name}`);
    store.select(null);
    fitView();
  };
  const openButton = h('button', { title: 'Open a setup file' }, 'Open…');
  openButton.addEventListener('click', async () => {
    const file = await pickFile('.json,application/json');
    if (file) openSetup(await file.text(), file.name);
  });
  const examplesMenu = menuButton(
    'Examples',
    examples.map((e, i) => ({ label: `${i + 1}. ${e.title}`, action: () => openSetup(e.text, e.fileName) })),
  );
  const saveButton = h('button', { title: 'Save the setup as a JSON file' }, 'Save…');
  saveButton.addEventListener('click', async () => {
    const name = await saveFile(fileName, serialiseSetup(store.get().setup), SETUP_FILE);
    if (name !== null) fileName = name;
  });

  // Exports are named after the setup file.
  const exportName = (suffix: string, kind: FileKind) => `${fileName.replace(/\.json$/i, '')}${suffix}${kind.ext}`;
  const picture = () => ({ view: getView(), state: store.get(), ...results(), ...toggles });
  const elementsTables = (): ExportTables => {
    const { setup } = store.get();
    return elementsExport(setup, warningsByElement(setup, results().trace.warnings));
  };
  const readoutsTables = (): ExportTables => {
    const { trace, gaussians } = results();
    return readoutsExport(store.get().setup, trace, gaussians);
  };
  const imageMenu = menuButton('Export image', [
    { label: 'SVG (vector)…', action: () => void saveFile(exportName('', SVG_FILE), benchSvg(picture()), SVG_FILE) },
    {
      label: 'PNG…',
      action: async () => {
        let png: Blob;
        try {
          png = await benchPng(picture());
        } catch (e) {
          showMessage('Could not export the image', (e as Error).message);
          return;
        }
        await saveFile(exportName('', PNG_FILE), png, PNG_FILE);
      },
    },
  ]);
  const tablesMenu = menuButton('Export tables', [
    { label: 'Elements as CSV…', action: () => void saveFile(exportName('-elements', CSV_FILE), toCsv(elementsTables()), CSV_FILE) },
    { label: 'Readouts as CSV…', action: () => void saveFile(exportName('-readouts', CSV_FILE), toCsv(readoutsTables()), CSV_FILE) },
  ]);

  const undoButton = h('button', {}, 'Undo');
  const redoButton = h('button', {}, 'Redo');
  undoButton.addEventListener('click', () => store.undo());
  redoButton.addEventListener('click', () => store.redo());

  const toggleButton = (label: string, key: keyof ViewToggles) => {
    const b = h('button', { class: 'toggle', 'aria-pressed': String(toggles[key]) }, label);
    b.addEventListener('click', () => {
      const next = { ...toggles, [key]: !toggles[key] };
      if (!next.showRays && !next.showGaussian) return;
      toggles = next;
      for (const fn of [...toggleListeners]) fn(toggles);
      requestFrame();
    });
    return b;
  };
  const fitButton = h('button', { title: 'Fit everything in view (or double-click empty bench space)' }, 'Fit');
  fitButton.addEventListener('click', () => fitView());
  const raysToggle = toggleButton('Rays', 'showRays');
  const gaussianToggle = toggleButton('Gaussian', 'showGaussian');

  const toolbar = h(
    'header',
    { class: 'toolbar' },
    h('span', { class: 'app-title' }, 'Optics bench'),
    sourceMenu,
    opticMenu,
    h('span', { class: 'sep' }),
    openButton,
    saveButton,
    examplesMenu,
    h('span', { class: 'sep' }),
    imageMenu,
    tablesMenu,
    h('span', { class: 'sep' }),
    undoButton,
    redoButton,
    h('span', { class: 'spacer' }),
    fitButton,
    h('span', { class: 'sep' }),
    h('span', { class: 'toolbar-label' }, 'Show'),
    h('div', { class: 'segmented', role: 'group', 'aria-label': 'Show' }, raysToggle, gaussianToggle),
  );

  // Panels
  const benchCanvas = h('canvas', { class: 'bench-canvas', 'aria-label': 'Optical bench' });
  const benchTooltip = h('div', { class: 'bench-tooltip', role: 'status' });
  benchTooltip.hidden = true;
  const bench = h('section', { class: 'panel bench' }, benchCanvas, benchTooltip);
  const panel = (cls: string, title: string, action?: HTMLElement) => {
    const body = h('div', { class: 'panel-body' });
    const section = h('section', { class: `panel ${cls}` }, h('h2', {}, h('span', {}, title), action), body);
    return { section, body };
  };
  const elements = panel('elements', 'Elements', copyButton('elements', () => toMarkdown(elementsTables())));
  const properties = panel('properties', 'Properties');
  const readouts = panel('readouts', 'Readouts', copyButton('readouts', () => toMarkdown(readoutsTables(), true)));
  const solver = panel('solver', 'Solver');
  root.replaceChildren(
    h('div', { class: 'app' }, toolbar, bench, elements.section, properties.section, readouts.section, solver.section),
  );

  const table = createElementsTable(elements.body, store);
  const props = createPropertiesPanel(properties.body, store);

  // Frame loop
  const schedule: (cb: () => void) => void =
    typeof requestAnimationFrame === 'function' ? (cb) => requestAnimationFrame(cb) : (cb) => setTimeout(cb, 16);
  let pending = false;
  function requestFrame() {
    if (pending) return;
    pending = true;
    schedule(renderFrame);
  }
  function renderFrame() {
    pending = false;
    const state = store.get();
    const frame: Frame = { state, toggles, ...results() };
    const warnings = warningsByElement(state.setup, frame.trace.warnings);
    table.render(state, warnings);
    props.render(state, warnings);
    undoButton.disabled = !store.canUndo();
    redoButton.disabled = !store.canRedo();
    undoButton.title = store.canUndo() ? `Undo ${store.undoLabel()} (${shortcut('Z')})` : 'Nothing to undo';
    redoButton.title = store.canRedo() ? `Redo ${store.redoLabel()} (${shortcut('Z', true)})` : 'Nothing to redo';
    raysToggle.setAttribute('aria-pressed', String(toggles.showRays));
    gaussianToggle.setAttribute('aria-pressed', String(toggles.showGaussian));
    drawBenchNow();
    for (const fn of [...frameListeners]) fn(frame);
  }
  store.subscribe(requestFrame);

  // Bench: the view and hover change far more often than the setup, so they redraw only the canvas.
  const benchCtx = benchCanvas.getContext('2d');
  let view: View | null = null;
  let hover: BenchHover | null = null;
  let benchDrawPending: number | null = null;
  const benchSize = (): [number, number] => [bench.clientWidth, bench.clientHeight];
  function fitView() {
    const { trace, gaussians } = results();
    view = fitAll(store.get().setup, trace, ...benchSize(), gaussians);
    requestBenchDraw();
  }
  const getView = (): View => {
    const [width, height] = benchSize();
    if (!view || view.widthPx < 2 || view.heightPx < 2) {
      const { trace, gaussians } = results();
      view = fitAll(store.get().setup, trace, width, height, gaussians);
    } else if (view.widthPx !== width || view.heightPx !== height) view = resizeView(view, width, height);
    return view;
  };
  /** Matches the canvas's pixel size to its CSS size and the device pixel ratio; true if it changed. */
  const syncCanvasSize = (): boolean => {
    const dpr = window.devicePixelRatio || 1;
    const width = Math.max(1, Math.round(bench.clientWidth * dpr));
    const height = Math.max(1, Math.round(bench.clientHeight * dpr));
    if (benchCanvas.width === width && benchCanvas.height === height) return false;
    benchCanvas.width = width;
    benchCanvas.height = height;
    return true;
  };
  function renderTooltip() {
    if (!hover) {
      benchTooltip.hidden = true;
      return;
    }
    const lines = hoverLines(store.get(), results().gaussians, hover.z, hover.y);
    benchTooltip.replaceChildren(...lines.map((line, i) => h('div', { class: i === 0 ? 'pos' : '' }, line)));
    benchTooltip.hidden = false;
    const [width, height] = benchSize();
    const left = hover.px + 14 + benchTooltip.offsetWidth > width ? hover.px - 14 - benchTooltip.offsetWidth : hover.px + 14;
    const top = hover.py + 16 + benchTooltip.offsetHeight > height ? hover.py - 10 - benchTooltip.offsetHeight : hover.py + 16;
    benchTooltip.style.left = `${Math.max(left, 0)}px`;
    benchTooltip.style.top = `${Math.max(top, 0)}px`;
  }
  function drawBenchNow() {
    if (benchDrawPending !== null) cancelAnimationFrame(benchDrawPending);
    benchDrawPending = null;
    if (!benchCtx) return;
    syncCanvasSize();
    const { trace, gaussians } = results();
    drawBench(benchCtx, getView(), store.get(), trace, gaussians, {
      ...toggles,
      hoverZ: hover?.z ?? null,
      hoverId: hover?.id ?? null,
    });
    renderTooltip();
  }
  function requestBenchDraw() {
    if (benchDrawPending === null && !pending) benchDrawPending = requestAnimationFrame(drawBenchNow);
  }
  attachBenchInteraction(
    benchCanvas,
    store,
    getView,
    (v) => {
      view = v;
      requestBenchDraw();
    },
    {
      onHover(next) {
        hover = next;
        requestBenchDraw();
      },
      onFit: fitView,
    },
  );
  const onResize = () => {
    if (syncCanvasSize()) requestBenchDraw();
  };
  if (typeof ResizeObserver === 'function') new ResizeObserver(onResize).observe(bench);
  // Browser zoom changes the device pixel ratio without resizing the bench.
  window.addEventListener('resize', onResize);

  window.addEventListener('keydown', (e) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || isTyping(e.target)) return;
    const key = e.key.toLowerCase();
    if (key === 'z' && !e.shiftKey) store.undo();
    else if ((key === 'z' && e.shiftKey) || key === 'y') store.redo();
    else return;
    e.preventDefault();
  });

  requestFrame();

  return {
    store,
    benchCanvas,
    readoutsEl: readouts.body,
    solverEl: solver.body,
    toggles: () => toggles,
    onTogglesChange(fn) {
      toggleListeners.add(fn);
      return () => toggleListeners.delete(fn);
    },
    results,
    onFrame(fn) {
      frameListeners.add(fn);
      return () => frameListeners.delete(fn);
    },
    requestFrame,
    setCatalogueAction(action) {
      catalogueAction = action;
    },
  };
}
