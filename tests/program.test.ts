// The hubs' "Control estantes" sheets → plan. Made-up racks and products; the layout is the real one.
import { describe, expect, it } from 'vitest';
import { normalize } from '../src/generator/normalize';
import type { Product, Role, SortingRow } from '../src/generator/types';
import { levelOf, planLocations } from '../src/lib/plan/levels';
import { viewFromPayload } from '../src/lib/plan/model';
import { levelIn, parseProgram, programPlan, PROGRAM_TABS } from '../src/lib/plan/program';
import { buildTracking, doneAfter, outcomeOf } from '../src/lib/seguimiento/data';
import { readXlsx, type Cells } from '../src/lib/xlsx';
import { parseAdminRequest } from '../supabase/functions/_shared/plan_admin';

const HEAD = ['Grupo', 'Unidad del recorrido', 'Pasillo / código', 'Estante', 'SKUs estimados', 'Positivos estimados', 'Responsable', 'Día sugerido', 'Frecuencia', 'Semana 1', 'Semana 2', 'Semana 3', 'Semana 4', 'Estado del plan', 'Observación'];
const INV = 'Auxiliar de inventarios';
const AM = 'Líder de turno matutino';
const PM = 'Líder de turno vespertino';
const row = (group: string, label: string, aisle: string, rack: string, who: string, freq: string, weeks: string[], state = 'Asignado') => [group, label, aisle, rack, '1', '1', who, '', freq, ...weeks, state, ''];
const every = (d: string) => [d, d, d, d];

const CALENDAR: Cells = [HEAD,
  row('Frescos', 'A1', 'A', '1', INV, 'Semanal', every('Miércoles')),
  row('Frescos', 'A2', 'A', '2', INV, 'Semanal', every('Jueves')),
  row('Congelados', 'B01', 'B01', '', INV, 'Quincenal', ['Viernes', '', 'Viernes', '']),
  row('Congelados', 'CARNES2', 'CARNES2', '', INV, 'Quincenal', ['Viernes', '', 'Viernes', '']),
  row('Abarrotes', 'A1', 'A', '1.0', INV, 'Semanal', every('Martes')),
  row('Abarrotes', 'E5-1', 'E', '5', AM, 'Mensual', ['Martes', '', '', '']),
  row('Abarrotes', 'E5-2', 'E', '5', PM, 'Mensual', ['', 'Martes', '', '']),
  row('Abarrotes', '1-1', '1', '1', PM, 'Mensual', ['Jueves', '', '', '']),
  row('Abarrotes', 'X9', 'X', '9', PM, 'Mensual', ['Jueves', '', '', '']),
  row('Abarrotes', 'FAR1', 'FAR', '1', PM, 'Mensual', ['Jueves', '', '', '']),
];
const PROGRAM: Cells = [['Semana', 'Posición', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes'],
  ['1.0', INV, '', 'A1', 'Frescos parte 1', 'Frescos parte 2', 'B01, CARNES2'], ['1.0', AM, '', 'E5-1'], ['1.0', PM, '', '', '', '1-1, FAR1, X9'],
  ['2.0', INV, '', 'A1', 'Frescos parte 1', 'Frescos parte 2'], ['2.0', PM, '', 'E5-2'],
  ['3.0', INV, '', 'A1', 'Frescos parte 1', 'Frescos parte 2', 'B01, CARNES2'], ['4.0', INV, '', 'A1', 'Frescos parte 1', 'Frescos parte 2'],
];
const tabs = (cal = CALENDAR, prog = PROGRAM) => new Map<string, Cells>([['Calendario', cal], ['Programa estantes', prog], ['Seguimiento catálogo', [['Seguimiento del catálogo — Prueba']]]]);

const PRODUCTS: [string, string, string, string, string, string?][] = [ // sku, aisle, rack, level, temp, category
  ['S01', 'A', '1', '1', 'Ambiente'], ['S02', 'A', '1', '2', '1', 'carnes'], ['S03', 'B01', '1', '1', '-18'], ['S04', 'CARNES', '2', '1', '-18'],
  ['S05', 'E', '5', '1', 'Ambiente'], ['S06', 'E', '5', '1', 'Ambiente'], ['S07', 'E', '5', '2', 'Ambiente'], ['S08', 'E', '5', '', 'Ambiente'],
  ['S09', '1', '1', '3', 'Ambiente'], ['S10', 'FAR', '1', '1', 'Ambiente'],
];
const rule = (priority: number, match_regex: string, normalize_to: string | null, kind: 'freezer' | 'cold_room' | 'ignore' | 'shelf_aisle', category: 'carnes' | null = null) => ({ priority, match_regex, normalize_to, kind, group_label: null, active: true, category });
const RULES = [rule(1, '^.+$', 'Frescos', 'cold_room', 'carnes'), rule(2, '^B0*([1-9])$', 'B0$1', 'freezer'), rule(3, '^FAR$', null, 'ignore'), rule(4, '^[A-ZÑ]$', null, 'shelf_aisle')];
const norm = normalize({
  rules: RULES, tiers: () => ({ tier0: false, sales: null, rank: null }), stock: Object.fromEntries(PRODUCTS.map((p) => [p[0], 5])), sizingBasis: 'positive', walkingOrder: [],
  sorting: PRODUCTS.map(([sku, pasillo, estante, nivel, temp]): SortingRow => ({ name: `Producto ${sku}`, barcode: sku, pasillo, estante, nivel, temp })),
  products: PRODUCTS.map(([sku, , , , , category]): Product => ({ sku, name: `Producto ${sku}`, barcode: sku, unit: 'pz', category: (category ?? 'abarrotes') as Product['category'] })),
});
const ROLES: Role[] = (['aux_inv', 'lider_am', 'lider_pm'] as const).map((key) => ({ key, label: key, weeklyCapacity: 500, days: [1, 2, 3, 4, 5], active: true, capacityByDay: [100, 100, 100, 100, 100, 0, 0] }));
const START = '2026-12-07';
const build = (cycleStart = START) => programPlan({
  program: parseProgram(tabs()), hub: { hub_slug: 'mh-prueba', workdays: [1, 2, 3, 4, 5], walking_order: [], sizing_basis: 'positive', rotation_mode: 'physical' },
  roles: ROLES, rules: RULES, norm, cycleStart, anchorMonday: '2026-11-09', sortingVersion: 'v1',
});
const keysOn = (day: string, role: string) => build().payload.slots.find((s) => s.day === day && s.role === role)!.items.map((i) => i.unit_key);

describe('reading the sheet', () => {
  it('tells aisle-rack from rack-level', () => {
    expect(levelIn('1-1', '1', '1')).toBe('');
    expect(levelIn('10-1-3', '10', '1')).toBe('3');
    expect(levelIn('E5-2', 'E', '5')).toBe('2');
    expect(levelIn('F-EXH-2-4', 'F-EXH', '2')).toBe('4');
    expect(levelIn('CABECERA 1-1', 'CABECERA 1', '1')).toBe('');
    expect(levelIn('E6', 'E', '5')).toBeNull();
    expect(['2.0', '02', ' 2 ', '', '1.2'].map(levelOf)).toEqual(['2', '2', '2', '', '1.2']);
  });
  it('reads rows, the hub and agrees with Programa estantes', () => {
    const p = parseProgram(tabs());
    expect(p.hubName).toBe('Prueba');
    expect(p.rows).toHaveLength(10);
    expect(p.rows[4]).toMatchObject({ label: 'A1', aisle: 'A', rack: '1', level: '', role: 'aux_inv', weekly: true, days: [2, 2, 2, 2] });
    expect(p.warnings).toEqual([]);
  });
  it('says when the two tabs differ and what is not assigned', () => {
    const p = parseProgram(tabs([...CALENDAR, row('Abarrotes', 'Z1', 'Z', '1', AM, 'Mensual', ['', '', '', ''], 'Pendiente')], PROGRAM.filter((r) => r[1] !== AM)));
    expect(p.warnings).toEqual(['Sin asignar en la hoja, no se importan: Z1.', expect.stringContaining('E5-1 (Semana 1)')]);
  });
  it('stops at what it does not understand, with the row', () => {
    expect(() => parseProgram(new Map())).toThrow(/Calendario/);
    expect(() => parseProgram(tabs([HEAD.slice(0, 8)]))).toThrow(/frecuencia/);
    expect(() => parseProgram(tabs([HEAD, row('Abarrotes', 'A1', 'A', '1', 'Gerente', 'Mensual', every(''))]))).toThrow(/fila 2 \(A1\).*Gerente/);
    expect(() => parseProgram(tabs([HEAD, row('Abarrotes', 'A1', 'A', '1', AM, 'Mensual', every('Mar'))]))).toThrow(/día desconocido/);
    expect(() => parseProgram(tabs([HEAD, row('Abarrotes', 'E6', 'E', '5', AM, 'Mensual', every('Lunes'))]))).toThrow(/no coincide/);
  });
});

describe('the plan of a sheet', () => {
  it('puts each location on its day and person, with the app\'s names', () => {
    expect(keysOn('2026-12-08', 'aux_inv')).toEqual(['A-1']);
    expect(keysOn('2026-12-08', 'lider_am')).toEqual(['E-5 nivel 1']);
    expect(keysOn('2026-12-15', 'lider_pm')).toEqual(['E-5 nivel 2']);
    expect(keysOn('2026-12-09', 'aux_inv')).toEqual(['Frescos parte 1']);
    expect(keysOn('2026-12-10', 'aux_inv')).toEqual(['Frescos parte 2']);
    expect(keysOn('2026-12-11', 'aux_inv')).toEqual(['B01', 'CARNES2']);
    expect(keysOn('2026-12-18', 'aux_inv')).toEqual([]);
    expect(keysOn('2026-12-10', 'lider_pm')).toEqual(['1-1', 'X9', 'FAR1']);
  });
  it('reports what the sorting does not have instead of guessing, and passes the server\'s checks', () => {
    const { payload, unmatched, ignored } = build();
    expect(unmatched).toEqual(['X9']);
    expect(ignored).toEqual(['FAR1']);
    expect(payload.slots).toHaveLength(3 * 5 * 4);
    expect(payload.slots[0]).toMatchObject({ week: 1, global_week: 5, capacity: 100 });
    expect(parseAdminRequest(JSON.parse(JSON.stringify({ action: 'import_program', plan: payload })))).toMatchObject({ ok: true });
    expect(() => build('2026-12-08')).toThrow(/lunes/);
  });
  it('splits a rack by level and keeps apart the products without one', () => {
    const skus = (keys: string[]) => planLocations(norm, keys, 'positive').filter((u) => u.aisle === 'E').map((u) => [u.key, u.skus.map((k) => k.sku)]);
    expect(skus(['E-5 nivel 1', 'E-5 nivel 2'])).toEqual([['E-5 nivel 1', ['S05', 'S06']], ['E-5 nivel 2', ['S07']], ['E-5 (sin nivel asignado)', ['S08']]]);
    expect(skus(['E-5 nivel 1'])[1]).toEqual(['E-5 (sin nivel asignado)', ['S07', 'S08']]);
    expect(skus(['E-5'])).toEqual([['E-5', ['S05', 'S06', 'S07', 'S08']]]);
    expect(skus(['E-5', 'E-5 nivel 1']).map(([k]) => k)).toEqual(['E-5 nivel 1', 'E-5']);
  });
  it('confirming one level never marks the other', () => {
    const plan = { ...viewFromPayload(build().payload), status: 'active' as const };
    const t = buildTracking({
      plan, roles: [], walkingOrder: [], today: '2026-12-21', thresholds: { done_ratio: 0.8, late_window_days: 2, moved_threshold: 3, workdays: [1, 2, 3, 4, 5] },
      units: planLocations(norm, plan.slots.flatMap((s) => s.units.map((u) => u.unitKey)), 'positive'),
      conf: { last_event_ts: null, last_local_date: '2026-12-18', last_import_at: null, who: [['lider_am', null], ['aux_inv', null]], rows: [['S05', '2026-12-08', 0, '09:00'], ['S06', '2026-12-08', 0, '09:05'], ['S04', '2026-12-11', 1, '10:00']] },
    });
    const status = (key: string) => t.units.find((u) => u.key === key)!.visits.map((v) => v.result.status);
    expect(status('E-5 nivel 1')).toEqual(['done']);
    expect(status('E-5 nivel 2')).toEqual(['overdue']);
    expect(status('CARNES2')[0]).toBe('done');
    expect(status('E-5 (sin nivel asignado)')).toEqual([]);
    expect(t.units.find((u) => u.key === 'X9')!.inSorting).toBe(false);
  });
});

describe('Seguimiento: done or not', () => {
  const track = (rows: [string, string, number, string][], through = '2026-12-18', today = '2026-12-21') => {
    const plan = { ...viewFromPayload(build().payload), status: 'active' as const };
    return buildTracking({
      plan, roles: [], walkingOrder: [], today, thresholds: { done_ratio: 0.8, late_window_days: 2, moved_threshold: 3, workdays: [1, 2, 3, 4, 5] },
      units: planLocations(norm, plan.slots.flatMap((s) => s.units.map((u) => u.unitKey)), 'positive'),
      conf: { last_event_ts: null, last_local_date: through, last_import_at: null, who: [['lider_am', null], ['aux_inv', null]], rows },
    });
  };
  // E-5 nivel 1 is lider_am's on Dec 8, once in the cycle.
  const level1 = (t: ReturnType<typeof track>) => {
    const v = t.units.find((u) => u.key === 'E-5 nivel 1')!.visits[0]!;
    return [outcomeOf(v, t), doneAfter(v)];
  };
  it('counts whoever did it, and doing it later only adds the asterisk', () => {
    expect(level1(track([['S05', '2026-12-08', 1, '09:00'], ['S06', '2026-12-08', 1, '09:05']]))).toEqual(['done', false]);
    const late = track([['S05', '2026-12-17', 0, '09:00'], ['S06', '2026-12-17', 0, '09:05']]);
    expect(level1(late)).toEqual(['done', true]);
    expect(late.units.find((u) => u.key === 'E-5 nivel 1')!.visits[0]!.result.status).toBe('overdue'); // Desempeño keeps its window
  });
  it('is missed once its day passed and its data arrived, never before', () => {
    expect(level1(track([]))).toEqual(['missed', false]);
    expect(level1(track([], '2026-12-08', '2026-12-09'))[0]).toBe('missed');
    expect(level1(track([], '2026-12-07', '2026-12-09'))[0]).toBe('todo');
    expect(level1(track([], '2026-12-08', '2026-12-08'))[0]).toBe('todo');
  });
  it('a location with several weeks never borrows the next week\'s confirmation', () => {
    const t = track([]);
    const many = t.units.find((u) => u.inSorting && new Set(u.visits.map((v) => v.slot.week)).size > 1)!;
    const next = many.visits.find((v) => v.slot.week > many.visits[0]!.slot.week)!;
    const rows = many.skus.map((k): [string, string, number, string] => [k.sku!, next.slot.day, 0, '09:00']);
    const after = track(rows, '2027-01-01', '2027-01-04');
    const vs = after.units.find((u) => u.key === many.key)!.visits;
    expect(outcomeOf(vs[0]!, after)).toBe('missed');
    expect(outcomeOf(vs.find((v) => v.slot.day === next.slot.day)!, after)).toBe('done');
  });
  it('leaves out what the sorting does not have', () => {
    const t = track([]);
    expect(outcomeOf(t.units.find((u) => u.key === 'X9')!.visits[0]!, t)).toBe('gone');
  });
});

// ───────────── .xlsx ─────────────

async function zip(files: Record<string, string>, deflate: boolean): Promise<ArrayBuffer> {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const dir: Uint8Array[] = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const n = enc.encode(name);
    const data = deflate ? new Uint8Array(await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer()) : enc.encode(text);
    const head = new DataView(new ArrayBuffer(30));
    head.setUint32(0, 0x04034b50, true);
    head.setUint16(26, n.length, true);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(10, deflate ? 8 : 0, true);
    c.setUint32(20, data.length, true);
    c.setUint16(28, n.length, true);
    c.setUint32(42, at, true);
    parts.push(new Uint8Array(head.buffer), n, data);
    dir.push(new Uint8Array(c.buffer), n);
    at += 30 + n.length + data.length;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(10, Object.keys(files).length, true);
  end.setUint32(16, at, true);
  return new Blob([...parts, ...dir, new Uint8Array(end.buffer)] as BlobPart[]).arrayBuffer();
}

describe('reading an .xlsx', () => {
  const files = {
    'xl/workbook.xml': '<workbook><sheets><sheet name="Otra" sheetId="1" r:id="rId1"/><sheet name="Calendario" sheetId="2" r:id="rId2"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>',
    'xl/sharedStrings.xml': '<sst><si><t>Líder &amp; más</t></si><si><r><t>dos </t></r><r><t xml:space="preserve">partes</t></r></si></sst>',
    'xl/worksheets/sheet2.xml': '<worksheet><sheetData><row r="1"><c r="A1" s="1" t="s"><v>0</v></c><c r="B1" s="2"/><c r="C1"><v>5.0</v></c></row><row r="2"/><row r="3"><c r="AA3" t="s"><v>1</v></c><c r="AB3" t="inlineStr"><is><t>x</t></is></c></row></sheetData></worksheet>',
  };
  it.each([true, false])('cells keep their column, compressed: %s', async (deflate) => {
    const t = await readXlsx(await zip(files, deflate), PROGRAM_TABS);
    expect([...t.keys()]).toEqual(['Calendario']);
    const [first, empty, third] = t.get('Calendario')!;
    expect(first).toEqual(['Líder & más', '', '5.0']);
    expect(empty).toEqual([]);
    expect(third![26]).toBe('dos partes');
    expect(third![27]).toBe('x');
  });
  it('refuses what is not a zip', async () => {
    await expect(readXlsx(new TextEncoder().encode('Semana,Posición').buffer as ArrayBuffer, PROGRAM_TABS)).rejects.toThrow(/Excel/);
  });
});
