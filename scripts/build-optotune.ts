// Usage: npm run optotune [-- <folder>]   (default folder: optotune/)
//
// Builds src/data/optotune.json from Optotune's Zemax models of their focus-tunable lenses
// (https://www.optotune.com/software-download/, free after registration; unzip them into the folder).
// Each model is a sequential .zmx, loose or inside a Zemax archive (.zar), whose multi-configuration
// editor changes only the curvature of one surface, the membrane; the glasses come from the .AGF
// catalogues shipped beside it (or in the same archive), and model glasses from their nd and vd.
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { makeGlassLookup } from '../src/engine/glass';
import { decodeZmx } from '../src/engine/zmx';
import type { GlassData } from '../src/engine/types';
import { buildModel, parseAgf, replaceModelGlasses, type Model, type OptotuneLens } from './lib/optotune';
import { readZar } from './lib/zar';

const MODELS: Model[] = [
  {
    partNumber: 'EL-16-40-TC-5D',
    zmx: 'ZEMAX+model+for+Optotune+EL-16-40-TC/ZMX package EL-16-40-TC-XXX-5D/Sequential/EL-16-40-TC-XXX-5D [134-333-XX-R0-01].ZMX',
  },
  {
    partNumber: 'EL-16-40-TC-20D',
    zmx: 'ZEMAX+model+for+Optotune+EL-16-40-TC/ZMX package EL-16-40-TC-XXX-20D/Sequential/EL-16-40-TC-VIS-20D [134-333-XX-R0-01].ZMX',
  },
  {
    partNumber: 'EL-3-10',
    zmx: 'ZEMAX_model_for_Optotune_EL-3-10/ZMX EL-3-10 Non-TC (Fitz Roy) SC [137-766-00 Rev 0-01] update180406/ZMX EL-3-10 [137-766-00 Rev 0-01](OL1224)(-).zmx',
  },
  {
    partNumber: 'EL-3.1-10.8',
    archive: 'ZEMAX+model+for+Optotune+EL-3.1-10.8_EXT/ZMX EL-3.1-10.8 OL1224 (184-108-XX_Frey_P2.3.3 v260902) (nominal).zar',
    zmx: 'ZMX EL-3.1-10.8 OL1224 (184-108-XX_Frey_P2.3.3 v260902) (nominal).zmx',
  },
  {
    partNumber: 'ML-20-37',
    archive: 'ZEMAX+model+for+Optotune+ML-20-37/ZEMAX model for Optotune ML-20-37.zar',
    zmx: 'Optotune_ML-20-37 (36D).zmx',
  },
];

const bundled = makeGlassLookup();
const isAgf = (name: string) => /\.agf$/i.test(name);

/** The model's .zmx text and the glasses from the catalogues shipped with it. */
function readModel(folder: string, model: Model): { text: string; catalogue: Record<string, GlassData> } {
  const catalogue: Record<string, GlassData> = {};
  if (model.archive) {
    const entries = readZar(readFileSync(join(folder, model.archive)));
    const zmx = entries.find((e) => e.name === model.zmx);
    if (!zmx) throw new Error(`${model.archive} holds no ${model.zmx}; it has ${entries.map((e) => e.name).join(', ')}`);
    for (const e of entries.filter((e) => isAgf(e.name))) Object.assign(catalogue, parseAgf(decodeZmx(e.data)));
    return { text: decodeZmx(zmx.data), catalogue };
  }
  const path = join(folder, model.zmx);
  // Optotune ships the catalogues beside the .zmx or one folder up.
  for (const dir of [dirname(path), dirname(dirname(path))]) {
    for (const f of readdirSync(dir).filter(isAgf)) Object.assign(catalogue, parseAgf(decodeZmx(readFileSync(join(dir, f)))));
  }
  return { text: decodeZmx(readFileSync(path)), catalogue };
}

function main() {
  const folder = process.argv[2] ?? 'optotune';
  const lenses: OptotuneLens[] = [];
  const glasses: Record<string, GlassData> = {};
  for (const model of MODELS) {
    const { text, catalogue } = readModel(folder, model);
    const { text: withNames, glasses: modelGlasses } = replaceModelGlasses(text);
    const lens = buildModel(model, withNames);
    const available = { ...catalogue, ...modelGlasses };
    // Bundled glasses are used as they are; another lens's different data for the same name gets this lens's own copy.
    const renamed = new Map<string, string>();
    for (const s of lens.prescription.surfaces) {
      if (s.glassAfter === null || renamed.has(s.glassAfter) || bundled(s.glassAfter)) continue;
      const glass = available[s.glassAfter];
      if (!glass) throw new Error(`${model.partNumber}: glass ${s.glassAfter} is in none of its catalogues (or uses an unsupported formula)`);
      const existing = glasses[glass.name];
      const name = existing && JSON.stringify(existing) !== JSON.stringify(glass) ? `${glass.name}_${model.partNumber}` : glass.name;
      glasses[name] = { ...glass, name };
      renamed.set(s.glassAfter, name);
    }
    lens.prescription.surfaces = lens.prescription.surfaces.map((s) =>
      s.glassAfter && renamed.has(s.glassAfter) ? { ...s, glassAfter: renamed.get(s.glassAfter)! } : s,
    );
    lenses.push(lens);
    const linked = lens.tuning.linked?.length ? `, linked ${lens.tuning.linked.map((l) => `${l.surface}×${l.scale}`).join(' ')}` : '';
    console.log(
      `${model.partNumber}: surface ${lens.tuning.surface} adaptive${linked}, curvature ${lens.tuning.curvatureRange.join(' to ')} 1/mm, ` +
        `glasses ${[...new Set(lens.prescription.surfaces.flatMap((s) => (s.glassAfter ? [s.glassAfter] : [])))].join(', ')}`,
    );
  }
  writeFileSync('src/data/optotune.json', `${JSON.stringify({ glasses, lenses }, null, 2)}\n`);
  console.log(`Wrote ${lenses.length} lenses and ${Object.keys(glasses).length} glasses to src/data/optotune.json`);
}

main();
