// The morning task's script: which files are missing, and never sending an old download.
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JS script
import { emptyDay, entriesOf, isInventory, isReception, justDownloaded, missing, receptionCheck, receptionRows, sameHub, sentOf, shelvesOf, stockOf } from '../scripts/registros.mjs';

describe('registros.mjs', () => {
  const hubs = [{ hub_slug: 'a', display_name: 'A', workdays: [1, 2, 3, 4, 5] }, { hub_slug: 'b', display_name: 'B', workdays: [2, 3, 4, 5] }];
  it('asks for every day before today, weekends too, newest first, without the loaded ones', () => {
    // 2030-01-11 is a Friday; today is Monday.
    const m = missing(hubs, '2030-01-11', '2030-01-14', (h: string, d: string) => h === 'a' && d === '2030-01-12') as { hub: string; day: string }[];
    expect(m.map((x) => `${x.day.slice(8)}${x.hub}`)).toEqual(['13a', '13b', '12b', '11a', '11b']);
    expect(missing(hubs, '2030-01-14', '2030-01-14', () => false)).toEqual([]);
  });
  it('recognizes a hub with no confirmations by its stock, and only when it is clear', () => {
    const csv = (rows: [string, string][]) => `"sku",Final [AUTO],Otra\n${rows.map(([s, q]) => `${s},${q},"a,b"`).join('\n')}`;
    const base: [string, string][] = Array.from({ length: 20 }, (_, i) => [`S${i}`, String(i + 1)]);
    const own = stockOf(csv(base));
    const today = stockOf(csv(base.map(([s, q], i) => [s, i < 4 ? '0' : q])));
    const other = stockOf(csv(base.map(([s, q], i) => [s, i % 3 ? String(Number(q) + 5) : q])));
    expect(own.get('S3')).toBe('4');
    expect(sameHub(today, 'a', new Map([['a', own], ['b', other]])).ok).toBe(true);
    expect(sameHub(today, 'b', new Map([['a', own], ['b', other]])).ok).toBe(false);
    expect(sameHub(today, 'a', new Map([['b', other]]))).toMatchObject({ ok: false });
    expect(sameHub(today, 'a', new Map([['a', own], ['b', own]])).ok).toBe(false); // two hubs alike: a person decides
  });
  it('takes only a CSV downloaded in the last 3 minutes', () => {
    const f = (name: string, at: number) => ({ name, at });
    expect(justDownloaded([f('table-data - 1.csv', 900_000), f('table-data - 2.csv', 950_000), f('otro.csv', 999_000)], 1_000_000)).toBe('table-data - 2.csv');
    expect(justDownloaded([f('table-data - 1.csv', 100_000)], 1_000_000)).toBeNull();
  });
  describe('Registro de recepción', () => {
    const head = '\uFEFFProducto,Código de barras,SKU,Kg/Pz,Actualización recepción,Registrado por,ID órden compra,Recepción (kg o pz),Actualización envío,Posición armado';
    const row = (i: number, at: string, who: string, oc = '', envio = '') => `"P, ${i}",75${i},S${i},Pz,${at},${who},${oc},${i},${envio},[A-1-${i}]`;
    const at = (d: string, i: number) => `${d}T10:00:${String(i).padStart(2, '0')}.100-06:00`;
    const file = (d: string, shelf = 'A') => [head, ...Array.from({ length: 12 }, (_, i) => row(i, at(d, i), 'aux.x@calii.com')), row(20, '', '')].join('\n').replaceAll('[A-', `[${shelf}-`);
    const shelves = new Map([['a', shelvesOf(file('2030-01-10'))], ['b', shelvesOf(file('2030-01-10', 'B'))]]);
    const inv = entriesOf(file('2030-01-10'));
    it('keeps only the entradas: a name is a CSV, an e-mail is typed and loses its domain', () => {
      const r = receptionRows([head, row(1, at('2030-01-10', 1), 'Aux Recibo', 'C1'), row(2, at('2030-01-10', 2), 'aux.x@calii.com', '', '2030'), row(3, '', '')].join('\n'));
      expect(r).toEqual([['P, 1', '751', 'S1', 1, 'Pz', at('2030-01-10', 1), 'Aux Recibo', 'csv', 'C1', 0], ['P, 2', '752', 'S2', 2, 'Pz', at('2030-01-10', 2), 'aux.x', 'mano', '', 1]]);
      expect(() => receptionRows('a,b\n1,2')).toThrow(/falta la columna/);
    });
    it('tells our two files from any other Retool table', () => {
      const sorting = 'Producto,Proveedor,Código de barras,SKU proveedor,Posición armado,Pasillo,Estante,Nivel';
      expect([head, 'sku,Final [AUTO],Actualización recepción', sorting].map((h) => [isReception(h), isInventory(h)])).toEqual([[true, false], [false, true], [false, false]]);
    });
    it('refuses another hub, an earlier day and a later day', () => {
      expect(receptionCheck(file('2030-01-10'), 'a', '2030-01-10', shelves, inv)).toBe('');
      expect(receptionCheck(file('2030-01-10'), 'b', '2030-01-10', shelves, inv)).toMatch(/filtro Hub/);
      expect(receptionCheck(file('2030-01-09'), 'a', '2030-01-10', shelves, inv)).toMatch(/antes del/);
      expect(receptionCheck(file('2030-01-11'), 'a', '2030-01-10', shelves, inv)).toMatch(/ninguna entrada/);
      expect(receptionCheck(file('2030-01-10').split('\n').slice(0, 9).join('\n'), 'a', '2030-01-10', shelves, inv)).toMatch(/solo trae 8 de 13/);
    });
    it('accepts a day with no entradas only if all the hub received is abarrotes the CH sent before', () => {
      const none = file('2030-01-10').replace(/2030-01-10T[^,]*,[^,]*/g, ',');
      const day = (rows: string[]) => ['sku,Temp,Actualización recepción,Actualización salida', ...rows].join('\n');
      const sent = sentOf(day(['S1,Ambiente,,2030-01-09', 'S2,24,,2030-01-09', 'S3,4,,2030-01-09', 'S4,Ambiente,,']));
      expect([...sent]).toEqual(['S1', 'S2', 'S3']);
      const dry = ['S1,Ambiente,2030-01-10,', 'S2,24,2030-01-10,', 'S9,4,,'];
      expect(emptyDay(day(dry), sent)).toBe('');
      expect(emptyDay(day([...dry, 'S3,4,2030-01-10,']), sent)).toMatch(/1 de frío, 0 sin salida/);
      expect(emptyDay(day([...dry, 'S4,Ambiente,2030-01-10,']), sent)).toMatch(/0 de frío, 1 sin salida/); // a supplier's
      expect(receptionCheck(none, 'a', '2030-01-10', shelves, inv, '')).toBe('');
      expect(receptionCheck(none, 'a', '2030-01-10', shelves, inv, 'no')).toBe('no');
      expect(receptionCheck(none, 'b', '2030-01-10', shelves, inv, '')).toMatch(/filtro Hub/); // still has to be the hub's file
    });
  });
});
