export type CsvResult = {
  rows: string[][];
  /** The input had more rows than `maxRows`; the rest was not parsed. */
  truncated: boolean;
};

export type CsvSeparator = ',' | ';';

/**
 * The separator of the first record: the one used more often outside quotes. A tie, including a
 * record with neither, means a comma. Tabs and other separators are not detected.
 */
export function detectCsvSeparator(text: string): CsvSeparator {
  let commas = 0;
  let semicolons = 0;
  let quoted = false;
  let fieldStart = true;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]!;
    if (quoted) {
      if (char !== '"') continue;
      if (text[i + 1] === '"') i += 1;
      else quoted = false;
      continue;
    }
    if (char === '\n' || char === '\r') break;
    if (char === '"' && fieldStart) quoted = true;
    else if (char === ',') commas += 1;
    else if (char === ';') semicolons += 1;
    fieldStart = char === ',' || char === ';';
  }
  return semicolons > commas ? ';' : ',';
}

/**
 * Minimal RFC 4180 parser: quoted fields may hold separators, newlines (LF or CRLF) and `""` for a
 * quote. The separator is a comma or a semicolon, detected from the first record unless given. A
 * leading BOM is dropped, `\r\n`, `\n` and `\r` end a record, and a trailing newline adds no empty
 * record. Stops after `maxRows` records. Never throws: an unterminated quote ends the field at the
 * end of the input.
 */
export function parseCsv(input: string, maxRows = Infinity, separator?: CsvSeparator): CsvResult {
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  const delimiter = separator ?? detectCsvSeparator(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  // True once the current record has any content, so blank trailing lines add no record.
  let started = false;
  const endRecord = () => {
    row.push(field);
    rows.push(row);
    row = [];
    field = '';
    started = false;
  };
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i]!;
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else quoted = false;
      continue;
    }
    if (char === '"' && field === '') {
      quoted = true;
      started = true;
    } else if (char === delimiter) {
      row.push(field);
      field = '';
      started = true;
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i += 1;
      // A blank line is an empty record only inside the data, never at the end.
      if (started || field !== '' || row.length) endRecord();
      else rows.push(['']);
      if (rows.length > maxRows) return { rows: rows.slice(0, maxRows), truncated: true };
    } else {
      field += char;
      started = true;
    }
  }
  if (started || field !== '' || row.length) endRecord();
  // A file's trailing blank lines are not records.
  while (rows.length > 1 && rows.at(-1)!.length === 1 && rows.at(-1)![0] === '') rows.pop();
  return rows.length > maxRows
    ? { rows: rows.slice(0, maxRows), truncated: true }
    : { rows, truncated: false };
}
