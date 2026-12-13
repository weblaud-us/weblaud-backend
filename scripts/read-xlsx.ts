/**
 * Reads the cells of an .xlsx file: just enough for import-finance.ts, which
 * runs once, so that it needs no spreadsheet package.
 *
 * An .xlsx file is a zip of XML files. Formula cells carry the result that was
 * last calculated, which is what `value` returns.
 */
import { readFileSync } from 'fs';
import { inflateRawSync } from 'zlib';

interface Cell {
  value: string | number | null;
  isFormula: boolean;
}

export class XlsxSheet {
  constructor(
    readonly name: string,
    private readonly cells: Map<string, Cell>,
    readonly lastRow: number,
  ) {}

  value(ref: string): string | number | null {
    return this.cells.get(ref)?.value ?? null;
  }

  text(ref: string): string {
    return String(this.value(ref) ?? '').trim();
  }

  /** Null unless the cell holds a number. */
  number(ref: string): number | null {
    const value = this.value(ref);
    return typeof value === 'number' ? value : null;
  }

  isFormula(ref: string): boolean {
    return this.cells.get(ref)?.isFormula ?? false;
  }

  /** The first row, from `from` on, whose cell in `column` contains `label`. */
  rowWith(column: string, label: string, from = 1): number {
    for (let row = from; row <= this.lastRow; row++) {
      if (this.text(`${column}${row}`).includes(label)) return row;
    }
    throw new Error(
      `Can't find "${label}" in column ${column} of the ${this.name} sheet. Has the layout changed?`,
    );
  }
}

/** Name → contents, for every file in the zip. */
function unzip(zip: Buffer): Map<string, Buffer> {
  // The table of contents is at the end, before an optional comment.
  const end = zip.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end === -1) throw new Error('This is not an .xlsx file.');
  const files = new Map<string, Buffer>();
  let at = zip.readUInt32LE(end + 16);
  for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const name = zip.toString('utf8', at + 46, at + 46 + nameLength);
    const header = zip.readUInt32LE(at + 42);
    const start =
      header +
      30 +
      zip.readUInt16LE(header + 26) +
      zip.readUInt16LE(header + 28);
    const data = zip.subarray(start, start + size);
    files.set(name, method === 0 ? data : inflateRawSync(data));
    at +=
      46 + nameLength + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  return files;
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

function decode(xml: string): string {
  return xml.replace(/&(#x?)?(\w+);/g, (whole, numeric, body) => {
    if (!numeric) return ENTITIES[body] ?? whole;
    return String.fromCodePoint(parseInt(body, numeric === '#x' ? 16 : 10));
  });
}

function attribute(tag: string, name: string): string | undefined {
  const match = new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag);
  return match ? decode(match[1]) : undefined;
}

/** The text of a string, whole or split into runs of different formatting. */
const textOf = (xml: string) =>
  [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)]
    .map((match) => decode(match[1]))
    .join('');

function readCell(type: string | undefined, xml: string, shared: string[]) {
  if (type === 'inlineStr') return textOf(xml) || null;
  const raw = /<v(?:\s[^>]*)?>([\s\S]*?)<\/v>/.exec(xml)?.[1];
  if (raw === undefined) return null;
  if (type === 's') return shared[Number(raw)] || null;
  // 'str' is the text a formula returned, 'e' an error such as #REF!.
  if (type === 'str' || type === 'e') return decode(raw) || null;
  return Number(raw);
}

export function readXlsx(path: string): XlsxSheet[] {
  const files = unzip(readFileSync(path));
  const read = (name: string) => files.get(name)?.toString('utf8') ?? '';

  const shared = [
    ...read('xl/sharedStrings.xml').matchAll(/<si\/>|<si>([\s\S]*?)<\/si>/g),
  ].map((match) => textOf(match[1] ?? ''));

  const targets = new Map(
    [...read('xl/_rels/workbook.xml.rels').matchAll(/<Relationship\s[^>]*>/g)]
      .map(([tag]) => [attribute(tag, 'Id'), attribute(tag, 'Target')])
      // Relative to xl/, unless it starts at the root of the zip.
      .map(([id, target = '']) => [
        id,
        target.startsWith('/') ? target.slice(1) : `xl/${target}`,
      ]),
  );

  return [...read('xl/workbook.xml').matchAll(/<sheet\s[^>]*>/g)].map(
    ([tag]) => {
      const xml = read(targets.get(attribute(tag, 'r:id')) ?? '');
      const cells = new Map<string, Cell>();
      let lastRow = 0;
      for (const [, attributes, body = ''] of xml.matchAll(
        /<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g,
      )) {
        const ref = attribute(attributes, 'r');
        if (!ref) continue;
        cells.set(ref, {
          value: readCell(attribute(attributes, 't'), body, shared),
          isFormula: /<f[\s>/]/.test(body),
        });
        lastRow = Math.max(lastRow, Number(ref.replace(/\D/g, '')));
      }
      return new XlsxSheet(attribute(tag, 'name') ?? '', cells, lastRow);
    },
  );
}
