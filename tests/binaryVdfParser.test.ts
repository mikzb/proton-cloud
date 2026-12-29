import { describe, it, expect } from 'vitest';
import {
  computeShortcutAppId,
  parseShortcutsVdf,
  serializeShortcutsVdf,
} from '../server/steam/binaryVdfParser.js';

describe('Binary VDF shortcuts.vdf Parser', () => {
  it('round-trips Non-Steam shortcuts and converts signed int32 appid to unsigned compatdata ID', () => {
    // Signed int32 -1234567890 -> unsigned 3060399406
    const signedId = -1234567890;
    const expectedUnsigned = (signedId >>> 0).toString();

    const buf = serializeShortcutsVdf([
      {
        appId: signedId,
        appName: 'Chrono Trigger Modded',
        exe: '"/home/deck/Games/Chrono/chrono.exe"',
        startDir: '"/home/deck/Games/Chrono/"',
        launchOptions: 'PROTON_NO_ESYNC=1 %command%',
        tags: ['RPG', 'Non-Steam'],
      },
      {
        appName: 'GOG Classic RPG',
        exe: '"/games/gog/classic.exe"',
        tags: ['GOG'],
      },
    ]);

    const parsed = parseShortcutsVdf(buf);
    expect(parsed).toHaveLength(2);

    expect(parsed[0].appId).toBe(expectedUnsigned);
    expect(parsed[0].appName).toBe('Chrono Trigger Modded');
    expect(parsed[0].exe).toBe('"/home/deck/Games/Chrono/chrono.exe"');
    expect(parsed[0].launchOptions).toBe('PROTON_NO_ESYNC=1 %command%');
    expect(parsed[0].tags).toEqual(['RPG', 'Non-Steam']);

    expect(parsed[1].appName).toBe('GOG Classic RPG');
    expect(parsed[1].appId).toBe(
      computeShortcutAppId('"/games/gog/classic.exe"', 'GOG Classic RPG')
    );
    expect(Number(parsed[1].appId)).toBeGreaterThanOrEqual(0x80000000);
  });
});
