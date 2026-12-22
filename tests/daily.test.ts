// The daily Registro de inventario: reading the CSV, the checks against hub and day, who may load it.
// Same 46 columns as the real file; every value here is made up.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { COLUMNS, parseCsv, parseDaily, type DailyInput } from '../supabase/functions/_shared/daily_file';
import { handleDaily, type DailyDeps } from '../supabase/functions/_shared/daily_handler';
import type { HubCfg, LoginCfg } from '../supabase/functions/_shared/ic_conf';
import { proposedDate } from '../src/lib/daily/upload';

const HEADER = ['Requiere confirmar', 'Producto', 'Categoría', 'Código de barras', 'SKU proveedor', 'sku', 'Tiers', 'Disponible en app', 'Kg / Pz', 'Vida anaquel usuarios (min. días)', 'Vida anaquel usuarios (min. fecha)', 'Temp', 'Unidad', 'Nro. de unidades [MANUAL]', 'Notas', 'Peso neto o piezas por unidad', 'Actualización confirmación', 'Registrado por', 'Final [AUTO]', 'Inv. disponible app', 'Inv. día anterior', 'Pedidos digitalizados', 'Pedidos programados', 'Pedidos Uber', 'Pedidos Rappi', 'Pedidos Didi', 'Merma', 'Compra', 'Recepción', 'Envío', 'Salida', 'Solicitud', 'Delta (MANUAL - AUTO)', 'Última actualización disponibilidad en app', 'Faltante armador', 'Último faltante', 'Posición armado', 'Posición inventario', 'Actualización recepción', 'Actualización envío', 'Actualización salida', 'Discrepancia', 'Confirmación [MANUAL]', 'Delta (MANUAL - AUTO) (%)', 'Pedidos (total)', 'Pendiente confirmar'];
const q = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
const csv = (rows: Partial<Record<string, string>>[], header = HEADER) => '\ufeff' + [header, ...rows.map((r) => header.map((h) => r[h] ?? ''))].map((r) => r.map(q).join(',')).join('\r\n') + '\r\n';
const item = (sku: string, final: string, o: Partial<Record<string, string>> = {}) => ({ sku, Producto: `Producto "${sku}", 1 pz`, 'Final [AUTO]': final, 'Posición armado': '[X-1-2]', 'Recepción': '0', 'Pedidos (total)': '1', ...o });
const conf = (login: string, ts: string, manual = '3') => ({ 'Registrado por': login, 'Actualización confirmación': ts, 'Nro. de unidades [MANUAL]': manual });

const hub = (hub_slug: string, login_id: string, display_name: string): HubCfg & { active: boolean } => ({ hub_slug, login_id, display_name, turno_split: '14:00:00', sheet_aliases: [], active: true });
const HUBS = [hub('mh-uno', 'uno', 'MH Uno'), hub('mh-dos', 'dos', 'MH Dos')];
const LOGINS: LoginCfg[] = [
  ...HUBS.flatMap((h): LoginCfg[] => [{ hub_slug: h.hub_slug, login: `aux.inventario.${h.login_id}`, assign: 'aux_inv', category_map: null }, { hub_slug: h.hub_slug, login: `aux.turno.${h.login_id}`, assign: 'by_turno', category_map: null }]),
  { hub_slug: 'mh-uno', login: 'aux.calidad.uno', assign: 'by_category', category_map: { '3. Graneles y abarrotes': 'aux_rec', '*': 'aux_cal' } },
];
const ask = (text: string, o: Partial<DailyInput> = {}) => parseDaily({ csv: text, hub: HUBS[0]!, date: '2030-01-08', hubs: HUBS, logins: LOGINS, categories: new Map([['AAA004', '3. Graneles y abarrotes']]), currentRows: 0, ...o });
const good = [
  item('AAA001', '5', { ...conf('aux.inventario.uno@x.test', '2030-01-08T06:27:17.761-06:00', '0'), Notas: 'una, con coma\ny salto', 'Delta (MANUAL - AUTO)': '-5', 'Confirmación [MANUAL]': '0' }),
  item('AAA002', '1.4000000000000001'),
  item('AAA003', '0', conf('aux.turno.uno@x.test', '2030-01-08T19:30:00.000-06:00')),
  item('AAA004', '2', conf('aux.calidad.uno@x.test', '2030-01-08T10:00:00.000-06:00')),
  item('AAA005', '', conf('alguien@x.test', '2030-01-08T10:00:00.000-06:00')),
];

describe('CSV', () => {
  it('reads quotes, commas and line breaks inside quotes, CRLF and the BOM', () => {
    expect(parseCsv('\ufeffa,"b ""x"", y"\r\n"1\n2",\r\n\r\n')).toEqual([['a', 'b "x", y'], ['1\n2', '']]);
    expect(parseCsv('a,b')).toEqual([['a', 'b']]);
  });
});

describe('daily file', () => {
  it('splits confirmations from stock; a confirmed 0 counts; the shift comes from the time', () => {
    const f = ask(csv(good));
    if ('error' in f) throw new Error(f.error);
    expect(f.doubts).toEqual([]);
    expect(f.rows).toBe(5);
    expect(f.events.map((e) => [e.sku, e.role_key])).toEqual([['AAA001', 'aux_inv'], ['AAA003', 'lider_pm'], ['AAA004', 'aux_rec'], ['AAA005', 'extra']]);
    // The same key the Sheet bridge builds, so a row that came both ways is stored once.
    expect(f.events[0]).toMatchObject({ qty_manual: 0, qty_conf: 0, qty_auto: 5, delta: -5, notas: 'una, con coma\ny salto', event_ts: '2030-01-08T12:27:17.761Z', src_key: 'mh-uno|AAA001|2030-01-08T12:27:17.761Z' });
    expect(f.stock[1]).toEqual(['AAA002', 1.4, '[X-1-2]', 0, null, 1]);
    expect(f.stock[4]![1]).toBeNull();
  });
  it("waste isn't an inventory difference: delta + Merma", () => {
    const at = conf('aux.inventario.uno@x.test', '2030-01-08T10:00:00.000-06:00');
    const f = ask(csv([['AAA001', '-4', '4'], ['AAA002', '-7', '8'], ['AAA003', '-0.976', '0.769'], ['AAA004', '-2', ''], ['AAA005', '', '3']]
      .map(([sku, d, m]) => item(sku!, '5', { ...at, 'Delta (MANUAL - AUTO)': d!, Merma: m! }))));
    if ('error' in f) throw new Error(f.error);
    expect(f.events.map((e) => e.delta)).toEqual([0, 1, -0.207, -2, null]);
  });
  it('finds columns by name, in any order', () => {
    const f = ask(csv(good, [...HEADER].reverse()));
    expect('events' in f && f.events).toHaveLength(4);
  });
  it('rejects missing columns, naming them, and files cut short', () => {
    expect(ask(csv(good, HEADER.filter((h) => h !== COLUMNS.login && h !== COLUMNS.merma)))).toEqual({ error: 'Al archivo le faltan columnas: Registrado por, Merma.' });
    expect(ask(csv(good).slice(0, -60))).toMatchObject({ error: expect.stringContaining('incompleto') });
    expect(ask('hola')).toHaveProperty('error');
    expect(ask(csv([]))).toEqual({ error: 'El archivo no tiene productos.' });
  });
  it('rejects the file of another hub, by its logins', () => {
    expect(ask(csv(good), { hub: HUBS[1]! })).toEqual({ error: 'Este archivo es de MH Uno, no de MH Dos.' });
  });
  it('rejects another day, also when only some confirmations are from it', () => {
    expect(ask(csv(good), { date: '2030-01-07' })).toMatchObject({ error: expect.stringContaining('son del 8 ene, no del 7 ene') });
    const mixed = [...good, item('AAA006', '1', conf('aux.inventario.uno@x.test', '2030-01-09T08:00:00.000-06:00'))];
    expect(ask(csv(mixed))).toMatchObject({ error: expect.stringContaining('también trae confirmaciones del 9 ene') });
    // 8 pm in Monterrey is already the next day in UTC: still the 8th
    expect(ask(csv([item('AAA001', '1', conf('aux.inventario.uno@x.test', '2030-01-09T02:00:00.000Z'))]))).toHaveProperty('events');
  });
  it('knows its own day by the shelf lives: accepts what was typed later, rejects a table that had not refreshed', () => {
    const shelf = (r: Partial<Record<string, string>>, i: number) => ({ ...r, 'Vida anaquel usuarios (min. días)': i % 2 ? '7' : '14', 'Vida anaquel usuarios (min. fecha)': i % 2 ? '2030-01-15' : '2030-01-22' });
    const late = [...good, item('AAA006', '1', conf('aux.inventario.uno@x.test', '2030-01-09T06:25:00.000-06:00')), item('AAA007', '1', conf('aux.inventario.uno@x.test', '2030-01-13T10:00:00.000-06:00'))];
    const f = ask(csv(late.map(shelf)));
    if ('error' in f) throw new Error(f.error);
    expect(f.events).toHaveLength(6);
    expect(ask(csv(good.map(shelf)), { date: '2030-01-07' })).toMatchObject({ error: expect.stringContaining('son del 8 ene, no del 7 ene') });
    expect(ask(csv([...good, item('AAA006', '1', conf('aux.inventario.uno@x.test', '2030-01-07T10:00:00.000-06:00'))].map(shelf)))).toHaveProperty('error');
    // A day nobody confirmed still proves its day, not its hub
    const quiet = ask(csv([item('AAA001', '1'), item('AAA002', '2')].map(shelf)));
    expect('error' in quiet ? quiet.error : quiet.doubts.map((d) => d.code)).toEqual(['hub']);
  });
  it('asks when the file cannot prove its hub, its day, or that it is complete', () => {
    const codes = (f: ReturnType<typeof ask>) => ('error' in f ? f.error : f.doubts.map((d) => d.code));
    expect(codes(ask(csv([item('AAA001', '1', conf('alguien@x.test', '2030-01-08T10:00:00-06:00'))])))).toEqual(['hub']);
    expect(codes(ask(csv([item('AAA001', '1')])))).toEqual(['hub', 'date']);
    expect(codes(ask(csv(good), { currentRows: 4000 }))).toEqual(['rows']);
  });
});

describe('ic-daily', () => {
  let log: string[] = [];
  let loaded: Record<string, unknown> | null = null;
  let bucketDown = false;
  const deps: DailyDeps = {
    adminPin: 'test-admin', ingestSecret: 'test-secret', today: '2030-01-09',
    config: async () => ({ hubs: [...HUBS, { ...hub('mh-cerrado', 'cer', 'MH Cerrado'), active: false }], logins: LOGINS }),
    currentRows: async () => 0,
    categories: async () => [['AAA004', 'Abarrotes']],
    saveOriginal: async (p) => {
      if (bucketDown) throw new Error('down');
      log.push(`save ${p}`);
    },
    load: async (p) => {
      log.push('load');
      loaded = p;
      return { ok: true };
    },
  };
  const send = async (o: { query?: string; text?: string; body?: Uint8Array; pin?: string | null; secret?: string | null } = {}) => {
    const r = await handleDaily({ params: new URLSearchParams(o.query ?? 'hub=mh-uno&date=2030-01-08'), body: o.body ?? new TextEncoder().encode(o.text ?? csv(good)), pin: o.pin === undefined ? 'test-admin' : o.pin, secret: o.secret ?? null }, deps);
    return { status: r.status, body: (await r.json()) as Record<string, unknown> };
  };
  beforeEach(() => {
    log = [];
    loaded = null;
    bucketDown = false;
  });

  it('loads with the admin PIN or the automatic task\'s secret, keeping the original first', async () => {
    expect((await send()).status).toBe(200);
    expect(log).toEqual(['save mh-uno/2030-01-08.csv.gz', 'load']);
    expect(loaded).toMatchObject({ hub_slug: 'mh-uno', local_date: '2030-01-08', route: 'upload', rows_in: 5 });
    expect((loaded!.events as { role_key: string }[])[2]!.role_key).toBe('aux_rec');
    expect((await send({ pin: null, secret: 'test-secret' })).status).toBe(200);
    expect(loaded).toMatchObject({ route: 'auto' });
  });
  it('stores nothing without a valid PIN or secret, or with a bad hub, day or file', async () => {
    for (const x of [{ pin: null }, { pin: 'otro' }, { pin: 'test-secret' }, { pin: null, secret: 'test-admin' }]) expect((await send(x)).status).toBe(401);
    for (const query of ['hub=mh-tres&date=2030-01-08', 'hub=mh-cerrado&date=2030-01-08', 'hub=mh-uno', 'hub=mh-uno&date=2030-02-31', 'hub=mh-uno&date=2030-01-10']) expect((await send({ query })).status).toBe(400);
    expect((await send({ query: 'hub=mh-dos&date=2030-01-08' })).status).toBe(422);
    expect((await send({ body: new Uint8Array([0x50, 0x4b, 0xff, 0xfe]) })).status).toBe(422); // an .xlsx
    expect(log).toEqual([]);
  });
  it('asks before loading what it cannot check, and loads once everything is confirmed', async () => {
    const text = csv([item('AAA001', '1')]);
    const r = await send({ text });
    expect(r).toMatchObject({ status: 409, body: { confirm: ['hub', 'date'] } });
    expect((await send({ text, query: 'hub=mh-uno&date=2030-01-08&confirm=hub' })).status).toBe(409);
    expect(log).toEqual([]);
    expect((await send({ text, query: 'hub=mh-uno&date=2030-01-08&confirm=hub,date' })).status).toBe(200);
  });
  it('loads nothing when the original could not be kept', async () => {
    bucketDown = true;
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await send()).status).toBe(500);
    expect(log).toEqual([]);
    quiet.mockRestore();
  });
});

describe('proposed day', () => {
  it('is the download date minus one: from the file name, else today', () => {
    expect(proposedDate('table-data - 2030-01-01T112619.249.csv', '2030-01-09')).toBe('2029-12-31');
    expect(proposedDate('registro.csv', '2030-01-09')).toBe('2030-01-08');
    expect(proposedDate('2031-01-01.csv', '2030-01-09')).toBe('2030-01-08'); // not a past download
  });
});
