import { describe, expect, it } from 'vitest';
import {
  API_ERROR_CODES,
  ASSET_CONTRACT_ERROR_CODES,
  ASSET_CONTRACT_HEADER,
  assetRenameSchema,
  assetSchema,
  assetV2Schema,
  lifecycleFingerprintSchema,
  projectAssetSchema,
  projectAssetV2Schema,
  projectDeleteSchema,
  storedFilename,
  taskDeleteSchema,
  taskMoveSchema,
} from './index';

const id = '00000000-0000-4000-8000-000000000001';
const fingerprint = `v1:${'a'.repeat(64)}`;
const asset = {
  id,
  kind: 'link',
  status: 'ready',
  name: 'Doc',
  blobPathname: null,
  url: 'https://example.com',
  contentType: null,
  sizeBytes: null,
  uploader: { id, name: null, email: 'a@example.test', avatarUrl: null },
  createdAt: '2026-11-15T00:00:00.000Z',
  canDelete: true,
};
const link = {
  id,
  projectId: id,
  projectName: 'P',
  asset,
  createdBy: id,
  createdAt: '2026-11-15T00:00:00.000Z',
  tags: [],
  teamOverride: false,
  teams: [],
  canUnlink: true,
  canRemove: false,
  taskOwned: false,
  task: null,
};

describe('asset contract schemas', () => {
  it('keeps the old payloads strict and the new ones optional in both directions', () => {
    expect(assetSchema.safeParse({ ...asset, canRename: true }).success).toBe(false);
    expect(projectAssetSchema.safeParse({ ...link, canMove: true }).success).toBe(false);
    // A new client parses an old server's payload, and its own capabilities.
    expect(assetV2Schema.parse(asset)).toEqual(asset);
    expect(projectAssetV2Schema.parse(link)).toEqual(link);
    expect(
      projectAssetV2Schema.parse({
        ...link,
        canDetach: false,
        canMove: true,
        asset: { ...asset, canRename: true },
      }),
    ).toMatchObject({ canMove: true, asset: { canRename: true } });
    expect(projectAssetV2Schema.safeParse({ ...link, extra: 1 }).success).toBe(false);
    expect(ASSET_CONTRACT_HEADER).toBe('X-Prismage-Asset-Contract');
  });

  it('lists the six refusal codes once, inside the shared enum', () => {
    expect(ASSET_CONTRACT_ERROR_CODES).toHaveLength(6);
    for (const code of ASSET_CONTRACT_ERROR_CODES) expect(API_ERROR_CODES).toContain(code);
    expect(new Set(API_ERROR_CODES).size).toBe(API_ERROR_CODES.length);
  });

  it('validates fingerprints and the lifecycle bodies strictly', () => {
    expect(lifecycleFingerprintSchema.safeParse(fingerprint).success).toBe(true);
    for (const bad of ['', 'v1:abc', `v2:${'a'.repeat(64)}`, `v1:${'A'.repeat(64)}`])
      expect(lifecycleFingerprintSchema.safeParse(bad).success).toBe(false);
    expect(taskDeleteSchema.safeParse({ assets: 'leave', fingerprint }).success).toBe(true);
    expect(taskDeleteSchema.safeParse({ assets: 'leave' }).success).toBe(false);
    expect(taskDeleteSchema.safeParse({ assets: 'keep', fingerprint }).success).toBe(false);
    expect(taskMoveSchema.safeParse({ projectId: id }).success).toBe(true);
    expect(taskMoveSchema.safeParse({ projectId: id, fingerprint, extra: 1 }).success).toBe(false);
    const reassign = { assets: 'reassign', fingerprint, projectId: id, transferAssetIds: [id] };
    expect(projectDeleteSchema.safeParse(reassign).success).toBe(true);
    expect(projectDeleteSchema.safeParse({ ...reassign, transferAssetIds: [id, id] }).success).toBe(
      false,
    );
    expect(projectDeleteSchema.safeParse({ ...reassign, projectId: undefined }).success).toBe(
      false,
    );
    expect(
      projectDeleteSchema.safeParse({ assets: 'delete', fingerprint, projectId: id }).success,
    ).toBe(false);
    const many = Array.from(
      { length: 10_001 },
      (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    );
    expect(projectDeleteSchema.safeParse({ ...reassign, transferAssetIds: many }).success).toBe(
      false,
    );
  });

  it('renames with a trimmed 1..255 name and nothing else', () => {
    expect(assetRenameSchema.parse({ name: '  a  ' })).toEqual({ name: 'a' });
    for (const bad of [{ name: '' }, { name: 'x'.repeat(256) }, { name: 'a', other: 1 }, {}])
      expect(assetRenameSchema.safeParse(bad).success).toBe(false);
  });

  it('takes the stored file name from the last pathname segment', () => {
    expect(storedFilename('assets/abc/résumé 1.pdf')).toBe('résumé 1.pdf');
    expect(() => storedFilename('assets/abc/')).toThrow();
  });
});
