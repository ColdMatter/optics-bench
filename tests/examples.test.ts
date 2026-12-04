import { describe, expect, test } from 'vitest';
import { parseSetup } from '../src/engine/io';
import { examples } from '../src/ui/examples';

describe('Examples menu', () => {
  test('every bundled example has a title and opens cleanly', () => {
    expect(examples.length).toBeGreaterThan(0);
    for (const e of examples) {
      expect(e.title, `${e.fileName} needs a title in src/ui/examples.ts`).not.toBe(e.fileName);
      expect(() => parseSetup(e.text), e.fileName).not.toThrow();
    }
  });
});
