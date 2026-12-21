// The morning task's script: which files are missing, and never sending an old download.
import { describe, expect, it } from 'vitest';
// @ts-expect-error plain JS script
import { justDownloaded, missing } from '../scripts/registros.mjs';

describe('registros.mjs', () => {
  const hubs = [{ hub_slug: 'a', display_name: 'A', workdays: [1, 2, 3, 4, 5] }, { hub_slug: 'b', display_name: 'B', workdays: [2, 3, 4, 5] }];
  it('asks for each hub\'s workdays before today, newest first, without the loaded ones', () => {
    // 2030-01-07 is a Monday; today is the next one.
    const m = missing(hubs, '2030-01-07', '2030-01-14', (h: string, d: string) => h === 'a' && d === '2030-01-08') as { hub: string; day: string }[];
    expect(m.map((x) => `${x.day.slice(8)}${x.hub}`)).toEqual(['11a', '11b', '10a', '10b', '09a', '09b', '08b', '07a']);
    expect(missing(hubs, '2030-01-14', '2030-01-14', () => false)).toEqual([]);
  });
  it('takes only a CSV downloaded in the last 3 minutes', () => {
    const f = (name: string, at: number) => ({ name, at });
    expect(justDownloaded([f('table-data - 1.csv', 900_000), f('table-data - 2.csv', 950_000), f('otro.csv', 999_000)], 1_000_000)).toBe('table-data - 2.csv');
    expect(justDownloaded([f('table-data - 1.csv', 100_000)], 1_000_000)).toBeNull();
  });
});
