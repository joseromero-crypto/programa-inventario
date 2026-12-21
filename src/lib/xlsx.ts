// Reads the cells of an .xlsx in the browser, with no library: a zip of XML files. Only what a Google
// Sheets download needs (shared, inline and formula strings, numbers); formats and dates are ignored.

export type Cells = string[][];

interface Entry { method: number; start: number; size: number }

function entries(v: DataView): Map<string, Entry> {
  let end = v.byteLength - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('El archivo no es un Excel (.xlsx).');
  const out = new Map<string, Entry>();
  let at = v.getUint32(end + 16, true);
  for (let i = v.getUint16(end + 10, true); i > 0; i--) {
    if (v.getUint32(at, true) !== 0x02014b50) throw new Error('El archivo está dañado.');
    const [name, extra, comment] = [v.getUint16(at + 28, true), v.getUint16(at + 30, true), v.getUint16(at + 32, true)];
    const local = v.getUint32(at + 42, true);
    out.set(new TextDecoder().decode(new Uint8Array(v.buffer, v.byteOffset + at + 46, name)), {
      method: v.getUint16(at + 10, true),
      size: v.getUint32(at + 20, true),
      start: local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true),
    });
    at += 46 + name + extra + comment;
  }
  return out;
}

const NAMED: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = (s: string) => s.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/gi, (_, hex: string, dec: string, name: string) =>
  hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(Number(dec)) : NAMED[name.toLowerCase()]!);
const attr = (tag: string, name: string) => decode(new RegExp(`(?:^|\\s)${name}="([^"]*)"`).exec(tag)?.[1] ?? '');
const texts = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([^<]*)<\/t>/g)].map((m) => decode(m[1]!)).join('');
const column = (ref: string) => [...ref.replace(/\d+$/, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;

/** The named sheets as rows of trimmed text. A sheet the file doesn't have is left out. */
export async function readXlsx(file: ArrayBuffer, wanted: string[]): Promise<Map<string, Cells>> {
  const zip = entries(new DataView(file));
  const read = async (path: string): Promise<string> => {
    const e = zip.get(path);
    if (!e) return '';
    const raw = new Blob([new Uint8Array(file, e.start, e.size)]);
    if (e.method === 0) return raw.text();
    return new Response(raw.stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
  };
  const [workbook, rels, strings] = await Promise.all([read('xl/workbook.xml'), read('xl/_rels/workbook.xml.rels'), read('xl/sharedStrings.xml')]);
  const shared = [...strings.matchAll(/<si>([\s\S]*?)<\/si>|<si\/>/g)].map((m) => texts(m[1] ?? ''));
  const targets = new Map([...rels.matchAll(/<Relationship\s([^>]*)>/g)].map((m) => [attr(m[1]!, 'Id'), attr(m[1]!, 'Target')]));

  const out = new Map<string, Cells>();
  for (const [, tag] of workbook.matchAll(/<sheet\s([^>]*)>/g)) {
    const name = attr(tag!, 'name');
    const target = targets.get(attr(tag!, 'r:id'));
    if (!wanted.includes(name) || !target) continue;
    const xml = await read(target.startsWith('/') ? target.slice(1) : `xl/${target}`);
    out.set(name, [...xml.matchAll(/<row(?:\s[^>]*?)?(?:\/>|>([\s\S]*?)<\/row>)/g)].map((r) => {
      const row: string[] = [];
      for (const [, a, body = ''] of (r[1] ?? '').matchAll(/<c\s([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const type = attr(a!, 't');
        const v = decode(/<v>([^<]*)<\/v>/.exec(body)?.[1] ?? '');
        row[column(attr(a!, 'r'))] = (type === 's' ? shared[Number(v)] ?? '' : type === 'inlineStr' ? texts(body) : v).trim();
      }
      return Array.from(row, (x) => x ?? '');
    }));
  }
  return out;
}
