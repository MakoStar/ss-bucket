import fs from 'node:fs';
import path from 'node:path';

const HEADERS = [
  '$RES_VER',
  '$CLIENT_VER',
  '$CLIENT_VER_COMP_MODE',
  '$GAME_VER',
  '$CLEAR_EXPIRED_FILES',
];

interface Mani {
  meta: Map<string, string[]>;
  bundles: string[];
}

/** 解析 mani 头部与资源行 */
function parseMani(text: string): Mani {
  const meta = new Map<string, string[]>();
  const bundles: string[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('$')) {
      const at = line.indexOf(':');
      const key = at === -1 ? line : line.slice(0, at);
      const value = at === -1 ? '' : line.slice(at + 1);
      const list = meta.get(key) ?? [];
      list.push(value);
      meta.set(key, list);
    } else {
      bundles.push(line);
    }
  }
  return { meta, bundles };
}

function first(mani: Mani, key: string, fallback = ''): string {
  return mani.meta.get(key)?.[0] ?? fallback;
}

/** 比较点分版本号 */
function cmpVersion(a: string, b: string): number {
  const left = String(a).split('.').map((n) => parseInt(n, 10) || 0);
  const right = String(b).split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(left.length, right.length); i += 1) {
    const l = left[i] ?? 0;
    const r = right[i] ?? 0;
    if (l > r) return 1;
    if (l < r) return -1;
  }
  return 0;
}

/** 合并版本头：RES_VER 取最大，CLIENT/GAME_VER 取最高，其余取最新 */
function mergeHeaders(base: Mani, patches: Mani[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const [key, values] of base.meta) out.set(key, [...values]);
  for (const patch of patches) {
    for (const [key, values] of patch.meta) {
      if (key === '$BIN_DIFF_PATCH_INFO') continue;
      out.set(key, [...values]);
    }
  }
  const all = [base, ...patches];
  const maxResVer = all.reduce((m, x) => (first(x, '$RES_VER') > m ? first(x, '$RES_VER') : m), '');
  if (maxResVer) out.set('$RES_VER', [maxResVer]);
  for (const key of ['$CLIENT_VER', '$GAME_VER']) {
    const best = all.reduce((m, x) => (cmpVersion(first(x, key), m) > 0 ? first(x, key) : m), '0.0.0');
    if (best !== '0.0.0') out.set(key, [best]);
  }
  return out;
}

/** 当前版本线的补丁 mani 路径（按补丁序号升序） */
export function latestLineManiPaths(metadataDir: string, platform: string): string[] {
  const baseName = `ss_${platform}.mani`;
  const patchRe = new RegExp(`^p_(\\d+)_[a-z]+\\.${baseName.replace(/\./g, '\\.')}$`, 'i');
  const basePath = path.join(metadataDir, baseName);
  if (!fs.existsSync(metadataDir) || !fs.existsSync(basePath)) return [];
  const baseResVer = Number(first(parseMani(fs.readFileSync(basePath, 'utf8')), '$RES_VER') || 0);
  const found: { index: number; file: string }[] = [];
  for (const entry of fs.readdirSync(metadataDir, { withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const match = patchRe.exec(entry.name);
    if (!match) continue;
    const file = path.join(metadataDir, entry.name);
    // 旧版本线的补丁序号会重置，RES_VER 早于 base 的剔除
    if (baseResVer && Number(first(parseMani(fs.readFileSync(file, 'utf8')), '$RES_VER') || 0) < baseResVer) continue;
    found.push({ index: Number(match[1]), file });
  }
  return found.sort((a, b) => a.index - b.index).map((h) => h.file);
}

/** 合成当前生效的完整清单：最新补丁的资源行即完整快照 */
export function synthesizeManifest(metadataDir: string, platform: string): string {
  const basePath = path.join(metadataDir, `ss_${platform}.mani`);
  if (!fs.existsSync(basePath)) throw new Error(`base manifest not found: ${basePath}`);

  const base = parseMani(fs.readFileSync(basePath, 'utf8'));
  const patches = latestLineManiPaths(metadataDir, platform).map((file) => parseMani(fs.readFileSync(file, 'utf8')));

  const bundles = (patches.length > 0 ? patches[patches.length - 1] : base).bundles.slice();
  const addPath = path.join(metadataDir, `ss_${platform}_add.mani`);
  if (fs.existsSync(addPath)) {
    const add = parseMani(fs.readFileSync(addPath, 'utf8'));
    const index = new Map<string, number>();
    bundles.forEach((line, i) => index.set(line.split('|')[0], i));
    for (const line of add.bundles) {
      const name = line.split('|')[0];
      const at = index.get(name);
      if (at === undefined) {
        index.set(name, bundles.length);
        bundles.push(line);
      } else {
        bundles[at] = line;
      }
    }
  }

  const headers = mergeHeaders(base, patches);
  const lines: string[] = [];
  const emitted = new Set<string>();
  for (const key of HEADERS) {
    if (!headers.has(key)) continue;
    lines.push(`${key}:${headers.get(key)![0]}`);
    emitted.add(key);
  }
  for (const [key, values] of headers) {
    if (emitted.has(key) || key.startsWith('$BIN_DIFF')) continue;
    for (const value of values) lines.push(`${key}:${value}`);
    emitted.add(key);
  }
  const latest = patches.length > 0 ? patches[patches.length - 1] : base;
  for (const value of latest.meta.get('$BIN_DIFF_PATCH_FILE') ?? []) {
    lines.push(`$BIN_DIFF_PATCH_FILE:${value}`);
  }
  lines.push(...bundles);
  return `${lines.join('\n')}\n`;
}
