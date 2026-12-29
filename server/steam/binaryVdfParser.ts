export interface SteamShortcut {
  appId: string;
  appName: string;
  exe: string;
  startDir: string;
  launchOptions: string;
  tags: string[];
}

// Standard IEEE 802.3 CRC32 table used by Steam for legacy shortcut AppID derivation
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

export function crc32(input: string): number {
  const buf = Buffer.from(input, 'utf8');
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Computes Steam's unsigned 32-bit shortcut AppID (matches compatdata/<appId>).
 */
export function computeShortcutAppId(exe: string, appName: string): string {
  const hash = crc32(`${exe}${appName}`);
  return ((hash | 0x80000000) >>> 0).toString();
}

type BinaryVdfMap = Record<string, unknown>;

/**
 * Pure TypeScript parser for Valve's Binary VDF format (userdata/<uid>/config/shortcuts.vdf).
 * Type tags:
 *   0x00 = nested map
 *   0x01 = null-terminated UTF-8 string
 *   0x02 = 32-bit little-endian integer
 *   0x08 = end of current map
 */
export function parseBinaryVdf(buffer: Buffer): BinaryVdfMap {
  let offset = 0;

  function readCString(): string {
    const start = offset;
    while (offset < buffer.length && buffer[offset] !== 0x00) {
      offset++;
    }
    const str = buffer.toString('utf8', start, offset);
    if (offset < buffer.length && buffer[offset] === 0x00) {
      offset++;
    }
    return str;
  }

  function readMap(): BinaryVdfMap {
    const map: BinaryVdfMap = {};
    while (offset < buffer.length) {
      const type = buffer[offset++];
      if (type === 0x08) {
        break;
      }
      const key = readCString();
      if (type === 0x00) {
        map[key] = readMap();
      } else if (type === 0x01) {
        map[key] = readCString();
      } else if (type === 0x02) {
        if (offset + 4 > buffer.length) break;
        map[key] = buffer.readInt32LE(offset);
        offset += 4;
      } else if (type === 0x03) {
        // float32
        if (offset + 4 > buffer.length) break;
        map[key] = buffer.readFloatLE(offset);
        offset += 4;
      } else if (type === 0x07) {
        // uint64
        if (offset + 8 > buffer.length) break;
        map[key] = buffer.readBigUInt64LE(offset).toString();
        offset += 8;
      } else {
        // Unknown binary tag — abort cleanly to avoid corrupt loop
        break;
      }
    }
    return map;
  }

  return readMap();
}

function getFieldCI(obj: BinaryVdfMap, target: string): unknown {
  if (target in obj) return obj[target];
  const lower = target.toLowerCase();
  for (const [k, v] of Object.entries(obj)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

export function parseShortcutsVdf(buffer: Buffer): SteamShortcut[] {
  const parsed = parseBinaryVdf(buffer);
  const shortcutsNode = getFieldCI(parsed, 'shortcuts');
  if (!shortcutsNode || typeof shortcutsNode !== 'object') {
    return [];
  }

  const results: SteamShortcut[] = [];
  for (const entry of Object.values(shortcutsNode as BinaryVdfMap)) {
    if (!entry || typeof entry !== 'object') continue;
    const rec = entry as BinaryVdfMap;

    const appName = String(getFieldCI(rec, 'AppName') ?? getFieldCI(rec, 'appname') ?? '').trim();
    const exe = String(getFieldCI(rec, 'Exe') ?? getFieldCI(rec, 'exe') ?? '').trim();
    const startDir = String(getFieldCI(rec, 'StartDir') ?? '').trim();
    const launchOptions = String(getFieldCI(rec, 'LaunchOptions') ?? '').trim();
    const rawAppId = getFieldCI(rec, 'appid');

    let appId: string;
    if (typeof rawAppId === 'number') {
      appId = (rawAppId >>> 0).toString();
    } else if (typeof rawAppId === 'string' && /^\d+$/.test(rawAppId)) {
      appId = rawAppId;
    } else {
      appId = computeShortcutAppId(exe, appName);
    }

    const tagsObj = getFieldCI(rec, 'tags');
    const tags: string[] = [];
    if (tagsObj && typeof tagsObj === 'object') {
      for (const t of Object.values(tagsObj as BinaryVdfMap)) {
        if (typeof t === 'string' && t.trim()) tags.push(t.trim());
      }
    }

    if (appName || exe) {
      results.push({
        appId,
        appName: appName || `Non-Steam Game (${appId})`,
        exe,
        startDir,
        launchOptions,
        tags,
      });
    }
  }

  return results;
}

/**
 * Serializes shortcut entries into valid Valve Binary VDF (used by tests and demo seeder).
 */
export function serializeShortcutsVdf(
  shortcuts: Array<{
    appId?: number;
    appName: string;
    exe: string;
    startDir?: string;
    launchOptions?: string;
    tags?: string[];
  }>
): Buffer {
  const chunks: Buffer[] = [];

  const writeCString = (s: string) => {
    chunks.push(Buffer.from(s, 'utf8'), Buffer.from([0x00]));
  };
  const writeStringField = (key: string, val: string) => {
    chunks.push(Buffer.from([0x01]));
    writeCString(key);
    writeCString(val);
  };
  const writeInt32Field = (key: string, val: number) => {
    chunks.push(Buffer.from([0x02]));
    writeCString(key);
    const b = Buffer.alloc(4);
    b.writeInt32LE(val | 0, 0);
    chunks.push(b);
  };

  // Root map: "shortcuts"
  chunks.push(Buffer.from([0x00]));
  writeCString('shortcuts');

  shortcuts.forEach((sc, idx) => {
    chunks.push(Buffer.from([0x00]));
    writeCString(String(idx));

    const idNum =
      sc.appId !== undefined
        ? sc.appId | 0
        : (Number(computeShortcutAppId(sc.exe, sc.appName)) | 0);
    writeInt32Field('appid', idNum);
    writeStringField('AppName', sc.appName);
    writeStringField('Exe', sc.exe);
    writeStringField('StartDir', sc.startDir ?? '');
    writeStringField('LaunchOptions', sc.launchOptions ?? '');

    chunks.push(Buffer.from([0x00]));
    writeCString('tags');
    (sc.tags ?? []).forEach((tag, tIdx) => {
      writeStringField(String(tIdx), tag);
    });
    chunks.push(Buffer.from([0x08])); // end tags

    chunks.push(Buffer.from([0x08])); // end entry
  });

  chunks.push(Buffer.from([0x08])); // end shortcuts
  chunks.push(Buffer.from([0x08])); // end root

  return Buffer.concat(chunks);
}
