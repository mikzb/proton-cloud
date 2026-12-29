import { describe, it, expect } from 'vitest';
import {
  extractLibraryPaths,
  hasActiveRemoteCache,
  parseAppManifest,
  parseTextVdf,
} from '../server/steam/vdfParser.js';

describe('Text VDF Parser', () => {
  it('parses modern and legacy libraryfolders.vdf paths', () => {
    const modern = `
// Valve libraryfolders
"libraryfolders"
{
  "0"
  {
    "path"    "/home/deck/.local/share/Steam"
    "label"   "Internal"
  }
  "1"
  {
    "path"    "/run/media/mmcblk0p1"
    "label"   "SD Card"
  }
}
`;
    expect(extractLibraryPaths(modern)).toEqual([
      '/home/deck/.local/share/Steam',
      '/run/media/mmcblk0p1',
    ]);

    const legacy = `
"LibraryFolders"
{
  "TimeNextStatsReport" "1700000000"
  "1" "D:\\\\SteamLibrary"
}
`;
    expect(extractLibraryPaths(legacy)).toEqual(['D:\\SteamLibrary']);
  });

  it('parses appmanifest_*.acf metadata including escaped quotes', () => {
    const acf = `
"AppState"
{
  "appid" "374320"
  "name" "DARK SOULS \\"III\\""
  "installdir" "DARK SOULS III"
  "LastUpdated" "1710000000"
  "SizeOnDisk" "25000000000"
}
`;
    const parsed = parseAppManifest(acf);
    expect(parsed).toEqual({
      appId: '374320',
      name: 'DARK SOULS "III"',
      installDir: 'DARK SOULS III',
      lastUpdated: 1710000000,
      sizeOnDisk: 25000000000,
    });
  });

  it('detects active vs empty remotecache.vdf', () => {
    const active = `
"367520"
{
  "ChangeNumber" "18"
  "user1.dat"
  {
    "root" "0"
    "size" "2048"
  }
}
`;
    const empty = `
"374320"
{
  "ChangeNumber" "0"
}
`;
    expect(hasActiveRemoteCache(active)).toBe(true);
    expect(hasActiveRemoteCache(empty)).toBe(false);
  });

  it('handles nested structures gracefully', () => {
    const parsed = parseTextVdf(`"a" { "b" { "c" "value" } }`);
    expect(parsed).toEqual({ a: { b: { c: 'value' } } });
  });
});
