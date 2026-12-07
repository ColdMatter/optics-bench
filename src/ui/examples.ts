/// <reference types="vite/client" />

/** The `examples/basics/` setups, bundled into the page so the Examples menu works with no files to hand. */
const files = import.meta.glob<string>('../../examples/basics/*.json', { query: '?raw', import: 'default', eager: true });

/** Menu titles, by file name. examples/README.md says what each one shows and what to try. */
const titles: Record<string, string> = {
  '01-point-source-ideal-lens.json': 'Point source, ideal lens',
  '02-collimated-beam-ideal-lens.json': 'Collimated beam, ideal lens',
  '03-gaussian-beam-and-m2.json': 'Gaussian beams and M²',
  '04-plano-convex-orientation.json': 'Plano-convex orientation',
  '05-chromatic-singlet.json': 'Chromatic focal shift: singlet',
  '06-chromatic-achromat.json': 'Chromatic focal shift: achromat',
  '07-off-axis-4f-relay.json': 'Off-axis 4f relay',
  '08-decentred-lens.json': 'Decentred lens',
  '09-aperture-stop.json': 'Aperture stop',
  '10-screens-through-focus.json': 'Screens through focus',
  '11-slm-blaze.json': 'SLM blaze',
  '12-slm-fresnel.json': 'SLM Fresnel lens',
  '13-slm-pitch-limit.json': 'SLM pixel-pitch limit',
  '14-overlap-warning.json': 'Overlapping elements',
  '15-solver-collimate.json': 'Solver: collimate a beam',
  '16-glass-extrapolated.json': 'Glass index extrapolated',
  '17-elliptical-beam-cylindrical-pair.json': 'Elliptical beam made round by cylindrical lenses',
};

export interface Example {
  /** The file name, which Save then suggests. */
  fileName: string;
  title: string;
  text: string;
}

export const examples: Example[] = Object.entries(files)
  .map(([path, text]) => {
    const fileName = path.slice(path.lastIndexOf('/') + 1);
    return { fileName, title: titles[fileName] ?? fileName, text };
  })
  .sort((a, b) => a.fileName.localeCompare(b.fileName));
