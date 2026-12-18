import { expect, it } from 'vitest';
import { formatBytes } from './bytes';

it('formats bytes in B, KB, MB and GB', () => {
  expect(formatBytes(0, 'en')).toBe('0 B');
  expect(formatBytes(1023, 'en')).toBe('1,023 B');
  expect(formatBytes(1536, 'en')).toBe('1.5 KB');
  expect(formatBytes(104857600, 'en')).toBe('100 MB');
  expect(formatBytes(5368709120, 'en')).toBe('5 GB');
});
