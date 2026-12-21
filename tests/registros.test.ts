// The morning task's script: which files are missing, and never sending an old download.
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JS script
import { justDownloaded, missing, sameHub, stockOf } from '../scripts/registros.mjs';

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
});
