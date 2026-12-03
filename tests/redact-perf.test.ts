import { expect, it } from 'vitest';
import { redact } from '../src/shared/tool-summary';

it('大量類 JWT 片段不會造成回溯爆量，JWT 仍會遮蔽', () => {
  const start = performance.now();
  redact('eyJ-'.repeat(50_000));
  expect(performance.now() - start).toBeLessThan(1000);
  expect(redact('x eyJhbGci.eyJzdWIi.sig y')).toBe('x *** y');
});
