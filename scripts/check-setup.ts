// Usage: npm run check-setup -- <setup.json> [more.json …]
//
// Validates each setup as the app's Open… does and prints what the readouts panel would:
// warnings, the focus of every point and collimated source per wavelength, Gaussian waists,
// and the spot and magnification on every screen. When the x and y planes differ, it prints each
// plane's block, prefixed [y] and [x], then where each Gaussian beam is round. Exits non-zero if
// any file fails to parse.
import { readFileSync } from 'node:fs';
import { focusPerWavelength, isOffAxis, screenMagnifications, screenStats, type Magnification } from '../src/engine/focus';
import { radiusAt, roundRegions, traceGaussians } from '../src/engine/gaussian';
import { parseSetup } from '../src/engine/io';
import { planesIdentical, projectToPlane } from '../src/engine/planes';
import { traceSetup } from '../src/engine/trace';
import type { Setup } from '../src/engine/types';

const mm = (v: number | null) => (v === null ? '—' : `${(Math.abs(v) < 5e-4 ? 0 : v).toFixed(3)} mm`);
const um = (v: number | null) => (v === null ? '—' : `${(v * 1e3).toFixed(2)} µm`);
const mag = (m: Magnification | undefined, spotRmsMm?: number | null) => {
  if (!m) return '';
  if (m.value === null) return `, M — (${m.reason})`;
  const objectSide = spotRmsMm != null && Math.abs(m.value) > 1e-9 ? `, object-side RMS ${um(spotRmsMm / Math.abs(m.value))}` : '';
  return `, M ${m.value.toPrecision(6)}${objectSide}`;
};

let failed = false;
for (const file of process.argv.slice(2)) {
  console.log(`== ${file}`);
  let setup;
  try {
    setup = parseSetup(readFileSync(file, 'utf8'));
  } catch (e) {
    console.log(`  cannot open: ${(e as Error).message}`);
    failed = true;
    continue;
  }
  if (planesIdentical(setup)) {
    printPlane(setup, '');
    continue;
  }
  for (const plane of ['y', 'x'] as const) printPlane(projectToPlane(setup, plane), `[${plane}] `);
  for (const source of setup.sources) {
    const offAxis = (['y', 'x'] as const).some((plane) => {
      const projected = projectToPlane(setup, plane);
      return isOffAxis(projected, projected.sources.find((s) => s.id === source.id)!);
    });
    if (offAxis) console.log(`  ${source.label}: off axis: each plane traces its own meridional fan, so neither is the sagittal focus`);
  }
  const [y, x] = (['y', 'x'] as const).map((plane) => {
    const projected = projectToPlane(setup, plane);
    return traceGaussians(projected, traceSetup(projected).endZ);
  });
  for (const gy of y!) {
    const gx = x!.find((g) => g.sourceId === gy.sourceId && g.wavelengthNm === gy.wavelengthNm);
    if (!gx) continue;
    const label = setup.sources.find((s) => s.id === gy.sourceId)?.label;
    const { points, stretches, everywhere } = roundRegions(gy, gx);
    const where = [...points.map((z) => [z, mm(z)] as const), ...stretches.map(([a, b]) => [a, `${mm(a)} to ${mm(b)}`] as const)]
      .sort((p, q) => p[0] - q[0])
      .map(([, text]) => text);
    console.log(`  ${label} ${gy.wavelengthNm} nm round at z ${everywhere ? 'everywhere' : where.length ? where.join(', ') : 'never'}`);
  }
}

/** What the readouts panel would show for one plane (or a setup whose planes are alike), each line prefixed. */
function printPlane(setup: Setup, prefix: string) {
  const log = (line: string) => console.log(`${prefix}${line}`);
  const trace = traceSetup(setup);
  for (const w of trace.warnings) log(`  warning: ${JSON.stringify(w)}`);
  const screens = setup.optics.filter((o) => o.kind === 'screen');
  const gaussians = traceGaussians(setup, trace.endZ);
  for (const source of setup.sources) {
    log(`  ${source.label} (${source.kind}, id ${source.id})`);
    const magnifications = screenMagnifications(setup, source.id);
    const magAt = (screenId: string, nm: number, spotRmsMm?: number | null) =>
      mag(magnifications.get(screenId)?.find((m) => m.wavelengthNm === nm), spotRmsMm);
    if (source.kind === 'gaussian') {
      for (const screen of screens) {
        if (screen.z < source.z) continue;
        for (const g of gaussians.filter((b) => b.sourceId === source.id)) {
          log(`    ${screen.label} @ z ${screen.z}, ${g.wavelengthNm} nm: w ${um(radiusAt(g, screen.z))}${magAt(screen.id, g.wavelengthNm)}`);
        }
      }
    }
    if (source.kind !== 'gaussian') {
      for (const f of focusPerWavelength(setup, source.id)) {
        const approx = f.approximate ? ' approx.' : '';
        log(`    ${f.wavelengthNm} nm: ${f.status}; paraxial z ${mm(f.paraxialZ)}, best z ${mm(f.bestZ)}${approx}, RMS at best ${um(f.rmsAtBestMm)}`);
      }
      const sourceTrace = trace.sources.find((s) => s.sourceId === source.id)!;
      for (const screen of screens) {
        for (const spot of screenStats(sourceTrace, screen.id)) {
          log(
            `    ${screen.label} @ z ${screen.z}, ${spot.wavelengthNm} nm: ${spot.heightsMm.length} rays, centroid ${mm(spot.centroidMm)}, RMS ${um(spot.rmsMm)}${magAt(screen.id, spot.wavelengthNm, source.kind === 'point' ? spot.rmsMm : null)}`,
          );
        }
      }
    }
  }
  for (const g of gaussians) {
    const label = setup.sources.find((s) => s.id === g.sourceId)?.label;
    for (const waist of g.waists) {
      const where = waist.collimated ? 'collimated' : `z ${mm(waist.z)}`;
      log(`  ${label} ${g.wavelengthNm} nm waist after ${waist.afterOpticId ?? 'source'}: w0 ${um(waist.radiusMm)}, ${where}`);
    }
    for (const w of g.warnings) log(`  ${label} ${g.wavelengthNm} nm Gaussian unreliable: ${w.kind} at ${w.opticId}`);
  }
}

if (failed) process.exit(1);
