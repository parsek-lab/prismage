import { expect, it } from 'vitest';
import { detectCsvSeparator, parseCsv } from './csv';

const rows = (input: string, max?: number) => parseCsv(input, max).rows;

it('splits records and fields', () => {
  expect(rows('a,b,c\n1,2,3')).toEqual([
    ['a', 'b', 'c'],
    ['1', '2', '3'],
  ]);
});

it('accepts CRLF, lone CR and a trailing newline without an empty record', () => {
  expect(rows('a,b\r\n1,2\r\n')).toEqual([
    ['a', 'b'],
    ['1', '2'],
  ]);
  expect(rows('a\rb\r')).toEqual([['a'], ['b']]);
  expect(rows('a\n\n\n')).toEqual([['a']]);
});

it('drops a leading BOM', () => {
  expect(rows('﻿name,age\nAda,36')[0]).toEqual(['name', 'age']);
});

it('keeps commas, newlines and escaped quotes inside quoted fields', () => {
  expect(rows('name,note\n"Doe, Jane","line one\nline two"\n"say ""hi""",x')).toEqual([
    ['name', 'note'],
    ['Doe, Jane', 'line one\nline two'],
    ['say "hi"', 'x'],
  ]);
  expect(rows('"a\r\nb",c')).toEqual([['a\r\nb', 'c']]);
});

it('keeps empty fields, empty quoted fields and short or long records as they are', () => {
  expect(rows('a,,c\n"",x\nonly\n1,2,3,4')).toEqual([
    ['a', '', 'c'],
    ['', 'x'],
    ['only'],
    ['1', '2', '3', '4'],
  ]);
  expect(rows('a,')).toEqual([['a', '']]);
});

it('treats a quote inside an unquoted field as a literal character', () => {
  expect(rows('5" pipe,ok')).toEqual([['5" pipe', 'ok']]);
});

it('keeps a blank line inside the data as an empty record', () => {
  expect(rows('a\n\nb')).toEqual([['a'], [''], ['b']]);
});

it('ends an unterminated quote at the end of the input without throwing', () => {
  expect(rows('a,"open\nstill open')).toEqual([['a', 'open\nstill open']]);
});

it('returns no rows for empty input', () => {
  expect(parseCsv('')).toEqual({ rows: [], truncated: false });
  expect(parseCsv('﻿')).toEqual({ rows: [], truncated: false });
});

it('stops at the row limit and reports it, but not when the data fits exactly', () => {
  const data = Array.from({ length: 10 }, (_, i) => `r${i},x`).join('\n');
  expect(parseCsv(data, 3)).toEqual({
    rows: [
      ['r0', 'x'],
      ['r1', 'x'],
      ['r2', 'x'],
    ],
    truncated: true,
  });
  expect(parseCsv(data, 10).truncated).toBe(false);
  expect(parseCsv(`${data}\n`, 10).truncated).toBe(false);
  expect(parseCsv(data, 9).truncated).toBe(true);
});

it.each([
  ['a,b,c\n1,2,3', ','],
  ['a;b;c\n1;2;3', ';'],
  ['﻿name;age\r\nAda;36', ';'],
  // Separators inside quotes, including escaped quotes, are not counted.
  ['"a;b;c",d,e\n1;2;3', ','],
  ['"a,b,c";d;e\n1,2,3', ';'],
  ['"say ""hi;hi;hi""";x;y', ';'],
  // Only the first record decides.
  ['a;b\n1,2,3,4,5', ';'],
  ['a,b\n1;2;3;4;5', ','],
  // Ties, no separator and empty input default to a comma.
  ['a,b;c', ','],
  ['a;b,c;d,e', ','],
  ['single\nline', ','],
  ['', ','],
  // A quote in the middle of an unquoted field is a literal character.
  ['5" pipe;x;y', ';'],
  // Tabs are not a separator.
  ['a\tb\tc\n1\t2\t3', ','],
] as const)('detects the separator of %j as %j', (input, expected) => {
  expect(detectCsvSeparator(input)).toBe(expected);
});

it('parses a semicolon file with commas as decimal marks and quoted separators', () => {
  expect(rows('name;price;note\r\nAda;1,50;"a;b"\r\nBo;2,25;"x ""y"""\r\n')).toEqual([
    ['name', 'price', 'note'],
    ['Ada', '1,50', 'a;b'],
    ['Bo', '2,25', 'x "y"'],
  ]);
});

it('keeps commas as data in a semicolon file and semicolons as data in a comma file', () => {
  expect(rows('a;b\n1,2;3')).toEqual([
    ['a', 'b'],
    ['1,2', '3'],
  ]);
  expect(rows('a,b\n1;2,3')).toEqual([
    ['a', 'b'],
    ['1;2', '3'],
  ]);
});

it('uses an explicit separator over the detected one', () => {
  expect(parseCsv('a;b,c', Infinity, ',').rows).toEqual([['a;b', 'c']]);
  expect(parseCsv('a;b,c', Infinity, ';').rows).toEqual([['a', 'b,c']]);
});

it('limits rows of a semicolon file the same way', () => {
  const data = Array.from({ length: 5 }, (_, i) => `r${i};x`).join('\n');
  expect(parseCsv(data, 2)).toEqual({
    rows: [
      ['r0', 'x'],
      ['r1', 'x'],
    ],
    truncated: true,
  });
});
