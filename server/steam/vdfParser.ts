export type VdfValue = string | VdfObject;
export interface VdfObject {
  [key: string]: VdfValue;
}

/**
 * Pure TypeScript parser for Valve KeyValues Text VDF format
 * (libraryfolders.vdf, appmanifest_*.acf, remotecache.vdf).
 */
export function parseTextVdf(input: string): VdfObject {
  const tokens: string[] = [];
  let i = 0;
  const len = input.length;

  while (i < len) {
    const ch = input[i];

    // Skip whitespace
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\ufeff') {
      i++;
      continue;
    }

    // Skip single-line comments //
    if (ch === '/' && input[i + 1] === '/') {
      while (i < len && input[i] !== '\n') i++;
      continue;
    }

    if (ch === '{' || ch === '}') {
      tokens.push(ch);
      i++;
      continue;
    }

    if (ch === '"') {
      i++;
      let str = '';
      while (i < len) {
        const c = input[i];
        if (c === '\\' && i + 1 < len) {
          const next = input[i + 1];
          if (next === '"' || next === '\\') {
            str += next;
            i += 2;
            continue;
          } else if (next === 'n') {
            str += '\n';
            i += 2;
            continue;
          } else if (next === 't') {
            str += '\t';
            i += 2;
            continue;
          }
        }
        if (c === '"') {
          i++;
          break;
        }
        str += c;
        i++;
      }
      tokens.push(str);
      continue;
    }

    // Unquoted token
    let str = '';
    while (i < len) {
      const c = input[i];
      if (c === ' ' || c === '\t' || c === '\r' || c === '\n' || c === '{' || c === '}' || c === '"') {
        break;
      }
      str += c;
      i++;
    }
    if (str.length > 0) {
      tokens.push(str);
    }
  }

  let cursor = 0;

  function parseObject(): VdfObject {
    const obj: VdfObject = {};
    while (cursor < tokens.length) {
      const key = tokens[cursor];
      if (key === '}') {
        cursor++;
        break;
      }
      cursor++;
      if (cursor >= tokens.length) break;

      const next = tokens[cursor];
      if (next === '{') {
        cursor++;
        obj[key] = parseObject();
      } else if (next === '}') {
        cursor++;
        break;
      } else {
        obj[key] = next;
        cursor++;
      }
    }
    return obj;
  }

  return parseObject();
}

export function getVdfKey(obj: VdfObject | undefined, targetKey: string): VdfValue | undefined {
  if (!obj || typeof obj !== 'object') return undefined;
  if (targetKey in obj) return obj[targetKey];
  const lower = targetKey.toLowerCase();
  for (const [k, v] of Object.entries(obj)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

export function getVdfObject(obj: VdfObject | undefined, targetKey: string): VdfObject | undefined {
  const val = getVdfKey(obj, targetKey);
  return val && typeof val === 'object' ? val : undefined;
}

export function getVdfString(obj: VdfObject | undefined, targetKey: string): string | undefined {
  const val = getVdfKey(obj, targetKey);
  return typeof val === 'string' ? val : undefined;
}

/**
 * Extracts all Steam library directory paths from libraryfolders.vdf.
 */
export function extractLibraryPaths(vdfContent: string): string[] {
  const root = parseTextVdf(vdfContent);
  const folders = getVdfObject(root, 'libraryfolders') ?? getVdfObject(root, 'LibraryFolders');
  if (!folders) return [];

  const paths: string[] = [];
  for (const [key, val] of Object.entries(folders)) {
    if (!/^\d+$/.test(key)) continue;
    if (typeof val === 'string' && val.trim().length > 0) {
      paths.push(val.trim());
    } else if (val && typeof val === 'object') {
      const p = getVdfString(val, 'path');
      if (p && p.trim().length > 0) {
        paths.push(p.trim());
      }
    }
  }
  return Array.from(new Set(paths));
}

export interface ParsedAppManifest {
  appId: string;
  name: string;
  installDir?: string;
  lastUpdated?: number;
  sizeOnDisk?: number;
}

export function parseAppManifest(vdfContent: string): ParsedAppManifest | null {
  const root = parseTextVdf(vdfContent);
  const appState = getVdfObject(root, 'AppState');
  if (!appState) return null;

  const appId = getVdfString(appState, 'appid');
  const name = getVdfString(appState, 'name');
  if (!appId || !name) return null;

  const lastUpdatedStr = getVdfString(appState, 'LastUpdated') ?? getVdfString(appState, 'lastupdated');
  const sizeStr = getVdfString(appState, 'SizeOnDisk');

  return {
    appId,
    name,
    installDir: getVdfString(appState, 'installdir'),
    lastUpdated: lastUpdatedStr ? Number(lastUpdatedStr) : undefined,
    sizeOnDisk: sizeStr ? Number(sizeStr) : undefined,
  };
}

/**
 * Checks whether a Steam userdata remotecache.vdf indicates active Steam Cloud files.
 */
export function hasActiveRemoteCache(vdfContent: string): boolean {
  const root = parseTextVdf(vdfContent);
  const topKeys = Object.keys(root);
  if (topKeys.length === 0) return false;
  const inner = root[topKeys[0]];
  if (!inner || typeof inner !== 'object') return false;

  for (const [k, v] of Object.entries(inner)) {
    const kl = k.toLowerCase();
    if (kl === 'changenumber' || kl === 'ostype') continue;
    if (v && typeof v === 'object') {
      return true;
    }
  }
  return false;
}
