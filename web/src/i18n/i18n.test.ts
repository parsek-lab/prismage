// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { NAMESPACES } from './namespaces';

const SRC_DIR = fileURLToPath(new URL('..', import.meta.url));
const I18N_DIR = fileURLToPath(new URL('.', import.meta.url));
const EN_LOCALES_DIR = join(I18N_DIR, 'locales', 'en');
const IT_LOCALES_DIR = join(I18N_DIR, 'locales', 'it');

const SOURCE_EXTENSIONS = ['.ts', '.tsx'];

function listSourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return listSourceFiles(path);
    }
    if (!SOURCE_EXTENSIONS.some((extension) => entry.name.endsWith(extension))) {
      return [];
    }
    if (entry.name.includes('.test.')) {
      return [];
    }
    return [path];
  });
}

function flattenKeys(value: unknown, prefix = ''): string[] {
  if (typeof value !== 'object' || value === null) {
    return [prefix];
  }
  return Object.entries(value).flatMap(([key, child]) =>
    flattenKeys(child, prefix ? `${prefix}.${key}` : key),
  );
}

function loadEnglishKeys(): Map<string, Set<string>> {
  const keys = new Map<string, Set<string>>();
  for (const name of NAMESPACES) {
    const contents = readFileSync(join(EN_LOCALES_DIR, `${name}.json`), 'utf8');
    const localeKeys = flattenKeys(JSON.parse(contents));
    // i18next resolves a plural base key to its locale-specific suffix.
    keys.set(
      name,
      new Set(
        localeKeys.flatMap((key) => [key, key.replace(/_(zero|one|two|few|many|other)$/, '')]),
      ),
    );
  }
  return keys;
}

function extractKeys(): { file: string; key: string }[] {
  const pattern = /\bt\(\s*(['"])([^'"]+)\1/g;
  const keys: { file: string; key: string }[] = [];

  for (const file of listSourceFiles(SRC_DIR)) {
    // Locale files and the i18n setup are not translation call sites.
    if (file.startsWith(I18N_DIR)) continue;

    const contents = readFileSync(file, 'utf8');
    for (const match of contents.matchAll(pattern)) {
      const key = match[2];
      if (key) keys.push({ file: relative(SRC_DIR, file), key });
    }
  }

  return keys;
}

describe('en locale', () => {
  it('has one file per registered namespace and no unregistered file', () => {
    const files = readdirSync(EN_LOCALES_DIR)
      .filter((name) => name.endsWith('.json'))
      .map((name) => name.replace(/\.json$/, ''))
      .sort();

    expect(files).toEqual([...NAMESPACES].sort());
  });

  it('defines every key used through t()', () => {
    const englishKeys = loadEnglishKeys();
    const missing = extractKeys()
      .filter(({ key }) => {
        const [namespace, rest] = key.includes(':') ? key.split(':', 2) : [undefined, key];
        if (namespace) {
          return !rest || !englishKeys.get(namespace)?.has(rest);
        }
        return ![...englishKeys.values()].some((keys) => keys.has(key));
      })
      .map(({ file, key }) => `${file}: ${key}`);

    expect(missing).toEqual([]);
  });
});

describe('it locale', () => {
  const read = (dir: string, name: string): string[] =>
    flattenKeys(JSON.parse(readFileSync(join(dir, `${name}.json`), 'utf8'))).sort();
  // Italian has a `many` category that English lacks; every plural family needs it.
  const pluralBase = (key: string) => key.replace(/_(one|many|other)$/, '');

  it('has one file per registered namespace and no unregistered file', () => {
    const files = readdirSync(IT_LOCALES_DIR)
      .filter((name) => name.endsWith('.json'))
      .map((name) => name.replace(/\.json$/, ''))
      .sort();

    expect(files).toEqual([...NAMESPACES].sort());
  });

  it('has the same keys as en in every namespace', () => {
    const problems = NAMESPACES.flatMap((name) => {
      const en = new Set(read(EN_LOCALES_DIR, name).map(pluralBase));
      const it = new Set(read(IT_LOCALES_DIR, name).map(pluralBase));
      return [
        ...[...en].filter((key) => !it.has(key)).map((key) => `${name}: missing ${key}`),
        ...[...it].filter((key) => !en.has(key)).map((key) => `${name}: extra ${key}`),
      ];
    });

    expect(problems).toEqual([]);
  });

  it('defines one/many/other for every plural family and keeps placeholders', () => {
    const problems = NAMESPACES.flatMap((name) => {
      const en = JSON.parse(readFileSync(join(EN_LOCALES_DIR, `${name}.json`), 'utf8'));
      const it = JSON.parse(readFileSync(join(IT_LOCALES_DIR, `${name}.json`), 'utf8'));
      const get = (tree: unknown, key: string) =>
        key
          .split('.')
          .reduce<unknown>((node, part) => (node as Record<string, unknown>)?.[part], tree);
      const placeholders = (text: unknown) =>
        String(text)
          .match(/{{\s*\w+\s*}}|<\/?\w+\/?>/g)
          ?.sort()
          .join();
      return flattenKeys(en).flatMap((key) => {
        const base = pluralBase(key);
        const out: string[] = [];
        if (base !== key) {
          for (const suffix of ['one', 'many', 'other']) {
            if (get(it, `${base}_${suffix}`) === undefined) out.push(`${name}: ${base}_${suffix}`);
          }
        } else if (placeholders(get(en, key)) !== placeholders(get(it, key))) {
          out.push(`${name}: placeholders differ in ${key}`);
        }
        return out;
      });
    });

    expect(problems).toEqual([]);
  });
});
