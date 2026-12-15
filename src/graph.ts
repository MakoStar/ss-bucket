import fs from 'node:fs';

import { load } from 'unity-asset-reader';

import type { BundleGraph } from './types.js';

/** 转换依赖列表为名称数组 */
function depNames(value: unknown, names: string[]): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === 'number' && item >= 0 && item < names.length) {
      out.push(names[item]);
    } else if (typeof item === 'string') {
      out.push(item);
    }
  }
  return out;
}

/** 解析依赖图 bundle 得到名称与依赖关系 */
export function extractGraph(bundlePath: string): BundleGraph {
  const env = load(fs.readFileSync(bundlePath));
  for (const asset of env.assets()) {
    if (asset.classId !== 290) continue;
    const tree = asset.data as Record<string, unknown>;
    const rawNames = tree.AssetBundleNames;
    const rawInfos = tree.AssetBundleInfos;
    if (!Array.isArray(rawNames) || !Array.isArray(rawInfos)) {
      throw new Error(`unexpected AssetBundleManifest layout in ${bundlePath}`);
    }

    const names: string[] = new Array(rawNames.length).fill('');
    for (const entry of rawNames) {
      if (!Array.isArray(entry) || entry.length < 2) continue;
      const [idx, name] = entry as [number, string];
      if (typeof idx === 'number' && idx >= 0 && idx < names.length) names[idx] = String(name);
    }

    const deps = new Map<string, string[]>();
    for (const name of names) deps.set(name, []);
    for (const entry of rawInfos) {
      if (!Array.isArray(entry) || entry.length < 2) continue;
      const [key, info] = entry as [number | string, Record<string, unknown>];
      const name = typeof key === 'number' ? names[key] : String(key);
      if (!name || !info || typeof info !== 'object') continue;
      deps.set(name, depNames(info.AssetBundleDependencies, names));
    }
    return { names, deps };
  }
  throw new Error(`AssetBundleManifest not found in ${bundlePath}`);
}
