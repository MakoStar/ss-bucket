import fs from 'node:fs';

import { load } from 'unity-asset-reader';

import type { AssetGroup, AssetRoute, OverrideManifest, ResMeta } from './types.js';

/** 读取对象字段值 */
function pick(obj: Record<string, unknown>, ...names: string[]): unknown {
  for (const name of names) {
    if (name in obj) return obj[name];
  }
  return undefined;
}

/** 解析 res_meta 的路由分组与覆盖表 */
export function parseResMeta(bundlePath: string): ResMeta {
  const env = load(fs.readFileSync(bundlePath));
  const routes: AssetRoute[] = [];
  const groups: AssetGroup[] = [];
  const overrides: Record<string, OverrideManifest> = {};

  for (const asset of env.assets()) {
    if (asset.classId !== 114) continue;
    const data = asset.data as { name?: string; fields?: Record<string, unknown> };
    const fields = data.fields ?? {};
    const mName = typeof data.name === 'string' ? data.name : '';

    if (mName === 'GameResourceConfig' || 'assetRouteConfigs' in fields) {
      const rawRoutes = pick(fields, 'assetRouteConfigs') as Record<string, unknown>[] | undefined;
      for (const r of rawRoutes ?? []) {
        routes.push({
          priority: Number(pick(r, 'Priority') ?? 0),
          assetRootPath: String(pick(r, 'AssetRootPath') ?? ''),
          patternType: Number(pick(r, 'BundleMapPatternType') ?? 0),
          pattern: String(pick(r, 'BundleMapPattern') ?? ''),
          subdivisionLevel: Number(pick(r, 'BundleMapSubdivisionLevel') ?? 0),
          presetGroup: String(pick(r, 'PresetGroupName') ?? ''),
        });
      }
      const rawGroups = pick(fields, 'groupConfigs') as Record<string, unknown>[] | undefined;
      for (const g of rawGroups ?? []) {
        groups.push({
          name: String(pick(g, 'GroupName') ?? ''),
          isWeakRef: Number(pick(g, 'IsWeakRef') ?? 0),
          cacheLimit: Number(pick(g, 'BundleCacheLimit') ?? -1),
        });
      }
    } else if (mName.startsWith('AssetOverrideManifest') || 'assetOverrideTag' in fields) {
      const tag = String(pick(fields, 'assetOverrideTag') ?? mName.replace('AssetOverrideManifest_', ''));
      const paths = ((pick(fields, 'assetPathList') as unknown[]) ?? []).map((p) => String(p));
      const topDirs: Record<string, number> = {};
      for (const p of paths) {
        const parts = p.split('/');
        const dir = parts.length > 2 ? parts[2] : '';
        topDirs[dir] = (topDirs[dir] ?? 0) + 1;
      }
      overrides[tag] = { tag, paths, topDirs };
    }
  }

  return { routes, groups, overrides };
}

/** 把通配模式转换为正则 */
function globToRegex(pattern: string): RegExp {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`);
}

/** 按路由规则归类 bundle 的资源目录 */
export function classifyRoute(routes: AssetRoute[], bundleName: string): string {
  for (const route of routes) {
    if (route.patternType === 1) {
      if (globToRegex(route.pattern).test(bundleName)) return route.assetRootPath;
    } else if (route.patternType === 0) {
      if (bundleName === route.pattern || bundleName.startsWith(`${route.pattern}-`)) {
        return route.assetRootPath;
      }
    }
  }
  return '';
}
