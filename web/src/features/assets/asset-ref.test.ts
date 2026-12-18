import { expect, it } from 'vitest';
import type { Asset } from 'shared';
import { resolveAssetRef } from './asset-ref';

const make = (n: number, name: string, kind: Asset['kind'] = 'file'): Asset => ({
  id: `00000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`,
  kind,
  status: 'ready',
  name,
  blobPathname: null,
  url: null,
  contentType: 'image/svg+xml',
  sizeBytes: 1,
  uploader: {
    id: '00000000-0000-4000-8000-0000000000c0',
    name: null,
    email: 'a@example.com',
    avatarUrl: null,
  },
  createdAt: '2026-01-01T00:00:00.000Z',
  canDelete: false,
});
const svg = make(1, '01_arch.svg');
const nested = make(2, 'diagrams/02_flow.svg');
const dupA = make(3, 'dup.png');
const dupB = make(4, 'dup.png');
const assets = [svg, nested, dupA, dupB, make(5, 'page', 'link')];

it('maps nested source paths to a unique flattened basename', () => {
  expect(resolveAssetRef('diagrams/01_arch.svg', assets)).toEqual({ asset: svg });
  expect(resolveAssetRef('./a/b/01_arch.svg?x=1#y', assets)).toEqual({ asset: svg });
  expect(resolveAssetRef('01%5Farch.svg', assets)).toEqual({ asset: svg });
});
it('prefers an exact path match', () => {
  expect(resolveAssetRef('diagrams/02_flow.svg', assets)).toEqual({ asset: nested });
});
it('keeps ambiguous duplicates unresolved and counts one linked asset once', () => {
  expect(resolveAssetRef('x/dup.png', assets)).toEqual({ asset: null });
  expect(resolveAssetRef('a/01_arch.svg', [svg, svg])).toEqual({ asset: svg });
});
it('matches stored basenames uniquely and refuses ambiguity across stored directories', () => {
  expect(resolveAssetRef('02_flow.svg', assets)).toEqual({ asset: nested });
  const stored = make(6, 'other/01_arch.svg');
  expect(resolveAssetRef('unknown/01_arch.svg', [svg, stored])).toEqual({ asset: null });
  expect(resolveAssetRef('other/01_arch.svg', [svg, stored])).toEqual({ asset: stored });
});
it('leaves missing assets and link assets unresolved', () => {
  expect(resolveAssetRef('nope.svg', assets)).toEqual({ asset: null });
  expect(resolveAssetRef('page', assets)).toEqual({ asset: null });
});
it.each([
  '../01_arch.svg',
  'a/../01_arch.svg',
  '%2e%2e/01_arch.svg',
  'a%2f..%2f01_arch.svg',
  'a//b.svg',
  'a%5Cb.svg',
  'a\\b.svg',
  '%zz',
  'a%00.svg',
])('rejects unsafe or malformed local path %s', (ref) =>
  expect(resolveAssetRef(ref, assets)).toEqual({ asset: null }),
);
it.each([
  undefined,
  '',
  'https://example.com/a.svg',
  'javascript:alert(1)',
  'data:image/png;base64,AA',
  '//evil.test/a.svg',
  '/api/x',
  '\\\\evil\\a',
  '#anchor',
  '?q',
])('does not treat %s as a local reference', (ref) =>
  expect(resolveAssetRef(ref, assets)).toBeNull(),
);
