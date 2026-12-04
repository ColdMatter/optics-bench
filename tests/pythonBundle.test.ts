// @vitest-environment node
import { build } from 'rolldown';
import { expect, test } from 'vitest';
import committed from '../python/optics_bench/engine.js?raw';

test('python/optics_bench/engine.js is the current engine (else run npm run build:python)', async () => {
  const out = await build({ input: 'src/pythonApi.ts', output: { format: 'iife' }, write: false });
  expect(out.output[0].code === committed).toBe(true);
});
