import fs from 'node:fs';

import { classifyRoute } from './resmeta.js';
import type {
  ComputePlanInput,
  ManifestEntry,
  ManifestMap,
  PlanItem,
  PlanReport,
  RawResource,
  ResMeta,
  RootRow,
} from './types.js';

/** 读取解码后的区服清单 */
export function readDecodedManifest(file: string): ManifestMap {
  const raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, RawResource>;
  const map: ManifestMap = new Map();
  for (const [key, value] of Object.entries(raw)) {
    const fileName = value.FileName && value.FileName.length > 0 ? value.FileName : key;
    map.set(fileName, {
      fileName,
      hash: String(value.Hash ?? '').toLowerCase(),
      version: Number(value.Version ?? 0),
      additionalPath: String(value.AdditionalPath ?? ''),
    });
  }
  return map;
}

/** 读取根清单的资源条目 */
export function readRootMani(file: string): Map<string, RootRow> {
  const out = new Map<string, RootRow>();
  if (!fs.existsSync(file)) return out;
  const text = fs.readFileSync(file, 'utf8');
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('$')) continue;
    const cols = line.split('|');
    if (cols.length < 4) continue;
    const key = cols[0].replace(/\.unity3d$/i, '');
    out.set(key, {
      hash: cols[1].toLowerCase(),
      size: Number(cols[2]) || 0,
      crc: Number(cols[3]) || 0,
    });
  }
  return out;
}

/** 读取根清单头部字段 */
export function readManiMeta(file: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!fs.existsSync(file)) return out;
  for (const rawLine of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('$')) continue;
    const sep = line.indexOf(':');
    if (sep > 1) out[line.slice(1, sep)] = line.slice(sep + 1);
  }
  return out;
}

export function computePlan(input: ComputePlanInput): PlanReport {
  const {
    config,
    platform,
    targetManifest,
    sourceManifest,
    targetGraph,
    sourceGraph,
    sourceRows,
    sourceResMeta,
    targetResMeta,
  } = input;
  const targetsRe = new RegExp(config.targetsRegex);
  const allowRe = new RegExp(config.allowRegex);
  const denyRe = new RegExp(config.denyRegex);

  const source = new Map<string, ManifestEntry>();
  const jpOverrideBases = new Set<string>();
  for (const [file, entry] of sourceManifest) {
    const lower = file.toLowerCase();
    if (!lower.endsWith('.unity3d')) continue;
    if (lower.endsWith('.jp.unity3d')) {
      jpOverrideBases.add(file.slice(0, -'.jp.unity3d'.length));
      continue;
    }
    const name = file.slice(0, -'.unity3d'.length);
    source.set(name, entry);
  }

  const targets = [...source.keys()].filter((name) => targetsRe.test(name)).sort();
  const targetSet = new Set(targets);

  const depsOf = (name: string): string[] => [
    ...(targetGraph.deps.get(name) ?? []),
    ...(sourceGraph.deps.get(name) ?? []),
  ];

  const want = new Set<string>();
  const stack: { name: string; depth: number }[] = [];
  for (const target of targets) {
    if (!want.has(target)) {
      want.add(target);
      stack.push({ name: target, depth: 0 });
    }
  }
  while (stack.length > 0) {
    const { name, depth } = stack.pop()!;
    if (depth >= config.maxDepth) continue;
    for (const dep of depsOf(name)) {
      if (!dep || want.has(dep)) continue;
      if (denyRe.test(dep) || !allowRe.test(dep)) continue;
      if (dep.toLowerCase().endsWith('.jp')) continue;
      want.add(dep);
      stack.push({ name: dep, depth: depth + 1 });
    }
  }

  let skipSame = 0;
  let skipNoSource = 0;
  const items: PlanItem[] = [];
  for (const name of [...want].sort()) {
    const src = source.get(name);
    if (!src) {
      skipNoSource += 1;
      continue;
    }
    const file = `${name}.unity3d`;
    const tgtEntry = targetManifest.get(file);
    if (tgtEntry && tgtEntry.hash && tgtEntry.hash === src.hash) {
      skipSame += 1;
      continue;
    }
    const row = sourceRows.get(name);
    const matchedRow = row && row.hash === src.hash;
    items.push({
      name,
      file,
      hash: src.hash,
      size: matchedRow ? row.size : 0,
      crc: matchedRow ? row.crc : 0,
      version: src.version,
      additionalPath: src.additionalPath,
      reason: targetSet.has(name) ? 'target' : 'dep',
      route: classifyRoute(sourceResMeta.routes, name),
      hasOverride: jpOverrideBases.has(name),
    });
  }

  const bytes = items.reduce((sum, item) => sum + item.size, 0);
  const overrideCounts = (meta: ResMeta): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const [tag, manifest] of Object.entries(meta.overrides)) out[tag] = manifest.paths.length;
    return out;
  };

  return {
    platform,
    targetRegion: config.targetRegion,
    sourceRegion: config.sourceRegion,
    targetsRegex: config.targetsRegex,
    rules: {
      allowRegex: config.allowRegex,
      denyRegex: config.denyRegex,
      maxDepth: config.maxDepth,
    },
    meta: {
      graph: { target: targetGraph.names.length, source: sourceGraph.names.length },
      resMeta: {
        source: {
          routes: sourceResMeta.routes.length,
          groups: sourceResMeta.groups.length,
          overrides: overrideCounts(sourceResMeta),
        },
        target: {
          routes: targetResMeta.routes.length,
          groups: targetResMeta.groups.length,
          overrides: overrideCounts(targetResMeta),
        },
      },
    },
    stats: {
      targetTotal: targetManifest.size,
      sourceTotal: sourceManifest.size,
      targetsMatched: targets.length,
      closureMembers: want.size,
      skipSame,
      skipNoSource,
      count: items.length,
      bytes,
    },
    items,
  };
}

