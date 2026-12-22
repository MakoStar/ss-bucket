import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { bspatch } from './bsdiff.js';
import type { Config } from './types.js';
import { drain, info, step } from './log.js';
import { latestLineManiPaths } from './synth.js';
import type { DownloadResult, PreparedRegion } from './types.js';

/** 执行抓取器命令并流式输出日志 */
async function runFetcher(bin: string, args: string[], cwd: string, verbose: boolean): Promise<string> {
  fs.mkdirSync(cwd, { recursive: true });
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { cwd, env: { ...process.env, NO_COLOR: '1' } });
    let tail = '';
    const collect = (chunk: Buffer): void => {
      const text = chunk.toString();
      tail = `${tail}${text}`.slice(-64 * 1024);
      if (verbose) process.stdout.write(text);
    };
    child.stdout?.on('data', collect);
    child.stderr?.on('data', collect);
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) {
        resolve(tail);
        return;
      }
      const lines = drain(tail).split(/\r?\n/).slice(-30).join('\n');
      reject(new Error(`ResourceFetcher failed (exit ${code}) args=${args.join(' ')}\n${lines}`));
    });
  });
}

/** 抓取器基础参数 */
function metaArgs(region: string, platform: string, patterns: string[], noMerge = false): string[] {
  return [
    '-s',
    `DEFAULT_REGION=${region}`,
    '-s',
    `DEFAULT_PLATFORM=${platform}`,
    '-s',
    'PATCH_UPDATE_TAG.PATCH_TAGS=[]',
    '-s',
    'TASK.CLIENT.FLAGS.OP.FILTER_OUTDATED_PATCH=false',
    ...(noMerge ? ['-s', 'TASK.CLIENT.FLAGS.OP.MERGE_PATCH=false'] : []),
    '-s',
    'TASK.CLIENT.FLAGS.OP.USE_RESOURCE_REGEX=true',
    '-s',
    `TASK.CLIENT.REGISTRY.RES_PATTERNS=[${patterns.join(',')}]`,
    'client',
    '--log_level',
    'info',
  ];
}

/** 转义正则特殊字符 */
function escapeRegex(value: string): string {
  return value.replace(/[.+*?^${}()|[\]\\]/g, '\\$&');
}

interface DecodedEntry {
  fileName: string;
  hash: string;
  version: number;
  additionalPath: string;
}

/** 读取解码后的区服清单 */
function loadDecodedEntries(jsonPath: string): Map<string, DecodedEntry> {
  const out = new Map<string, DecodedEntry>();
  if (!fs.existsSync(jsonPath)) return out;
  const raw = JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as Record<
    string,
    { FileName?: string; Hash?: string; Version?: number; AdditionalPath?: string }
  >;
  for (const [key, value] of Object.entries(raw)) {
    const fileName = value.FileName && value.FileName.length > 0 ? value.FileName : key;
    out.set(fileName, {
      fileName,
      hash: String(value.Hash ?? '').toLowerCase(),
      version: Number(value.Version ?? 0),
      additionalPath: String(value.AdditionalPath ?? ''),
    });
  }
  return out;
}

interface PlanStep {
  name: string;
  version: number;
  sequence: number;
  isNew: boolean;
}

/** 与 apply_order 相同：按 (序号, 版本, 名) 推进版本链 */
function applyOrder(baseVersion: number | null, patches: PlanStep[]): PlanStep[] {
  const ordered = [...patches].sort(
    (a, b) =>
      a.sequence - b.sequence ||
      a.version - b.version ||
      (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
  );
  const kept: PlanStep[] = [];
  let current = baseVersion;
  for (const patch of ordered) {
    if (current !== null && patch.version < current) continue;
    if (patch.isNew) kept.length = 0;
    kept.push(patch);
    current = patch.version;
  }
  return kept;
}

/** 官方波次声明的补丁名（$BIN_DIFF_PATCH_FILE） */
function collectWavePatchNames(metadataDir: string, platform: string): Set<string> {
  const names = new Set<string>();
  for (const file of latestLineManiPaths(metadataDir, platform)) {
    for (const raw of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
      const line = raw.trim();
      if (!line.startsWith('$BIN_DIFF_PATCH_FILE:')) continue;
      const name = line.slice('$BIN_DIFF_PATCH_FILE:'.length).split('|')[0]?.trim();
      if (name) names.add(name);
    }
  }
  return names;
}

interface OrphanPlan {
  fileName: string;
  base: DecodedEntry | null;
  steps: PlanStep[];
}

/** 找出受孤儿补丁影响的文件：解码清单里有、但不在官方波次记录中的补丁会让 apply_order 错位，剔除后重算 */
function detectOrphanPlans(
  root: string,
  cfg: Config,
  platform: string,
  files: string[],
): Map<string, OrphanPlan> {
  const base = path.join(root, cfg.workDir, 'res_meta', cfg.sourceRegion, platform);
  const decoded = loadDecodedEntries(
    path.join(base, 'output', 'Manifest', cfg.sourceRegion, `${platform}_resource_manifest.json`),
  );
  const metadataDir = path.join(base, 'output', 'Metadata', cfg.sourceRegion, platform);
  const waveNames = collectWavePatchNames(metadataDir, platform);
  const result = new Map<string, OrphanPlan>();

  for (const fileName of files) {
    const baseEntry = decoded.get(fileName) ?? null;
    const patches: PlanStep[] = [];
    for (const [name, entry] of decoded) {
      if (name === fileName || !name.endsWith(`.${fileName}`)) continue;
      const match = /^p_(\d+)_([a-z])\./.exec(name);
      if (!match) continue;
      patches.push({
        name,
        version: entry.version,
        sequence: Number(match[1]),
        isNew: match[2] === 'n',
      });
    }
    const plan = applyOrder(baseEntry?.version ?? null, patches);
    if (!plan.some((step) => !waveNames.has(step.name))) continue;
    const valid = applyOrder(
      baseEntry?.version ?? null,
      patches.filter((step) => waveNames.has(step.name)),
    );
    result.set(fileName, { fileName, base: baseEntry, steps: valid });
  }
  return result;
}

/** 回退合并：下载本体与有效补丁后在本地应用 bsdiff */
async function mergeOrphanPlans(
  bin: string,
  cwd: string,
  cfg: Config,
  platform: string,
  plans: Map<string, OrphanPlan>,
  verbose: boolean,
): Promise<void> {
  const patterns: string[] = [`(?:^${escapeRegex(`ss_${platform}.mani`)}$)`];
  for (const plan of plans.values()) {
    if (plan.base) patterns.push(`(?:^${escapeRegex(plan.base.fileName)}$)`);
    for (const step of plan.steps) patterns.push(`(?:^${escapeRegex(step.name)}$)`);
  }
  info(`${platform}: ${plans.size} file(s) fallback merge (manifest has patch outside wave records)`);
  await runFetcher(bin, metaArgs(cfg.sourceRegion, platform, patterns, true), cwd, verbose);

  const metadataDir = path.join(cwd, 'output', 'Metadata', cfg.sourceRegion, platform);
  const outDir = path.join(cwd, 'output', 'Uncensor', 'Resource', cfg.sourceRegion, platform);
  fs.mkdirSync(outDir, { recursive: true });
  for (const plan of plans.values()) {
    let current: Buffer | null = null;
    if (plan.base) {
      const file = path.join(metadataDir, plan.base.fileName);
      if (!fs.existsSync(file)) throw new Error(`fallback base missing: ${file}`);
      current = fs.readFileSync(file);
    }
    for (const step of plan.steps) {
      const file = path.join(metadataDir, step.name);
      if (!fs.existsSync(file)) throw new Error(`fallback patch missing: ${file}`);
      const patch = fs.readFileSync(file);
      if (step.isNew) {
        current = patch;
        continue;
      }
      if (!current) throw new Error(`fallback delta patch has no base: ${step.name}`);
      current = bspatch(current, patch);
    }
    if (!current) throw new Error(`fallback merge produced nothing for ${plan.fileName}`);
    fs.writeFileSync(path.join(outDir, plan.fileName), current);
  }
}

/** 抓取单个区服和平台的清单与元数据 */
export async function prepareRegionPlatform(
  bin: string,
  root: string,
  cfg: Config,
  region: string,
  platform: string,
  verbose: boolean,
): Promise<PreparedRegion> {
  const cwd = path.join(root, cfg.workDir, 'res_meta', region, platform);
  const patterns = [
    `(?:^${escapeRegex(`${platform}.unity3d`)}$)`,
    `(?:^${escapeRegex('res_meta.unity3d')}$)`,
    `(?:^${escapeRegex(`ss_${platform}.mani`)}$)`,
    `(?:^${escapeRegex(`ss_${platform}_add.mani`)}$)`,
    `(?:^p_\\d+_[a-z]+\\.${escapeRegex(`ss_${platform}.mani`)}$)`,
  ];
  step(`${region} ${platform}: syncing manifest, graph bundle and res_meta`);
  await runFetcher(bin, metaArgs(region, platform, patterns, true), cwd, verbose);
  const out = path.join(cwd, 'output');
  const metadataDir = path.join(out, 'Metadata', region, platform);
  const unpackDir = path.join(out, 'Unpack', region, platform);
  const pick = (name: string): string => {
    const unpacked = path.join(unpackDir, name);
    return fs.existsSync(unpacked) ? unpacked : path.join(metadataDir, name);
  };
  return {
    region,
    platform,
    manifestJson: path.join(out, 'Manifest', region, `${platform}_resource_manifest.json`),
    rootMani: path.join(metadataDir, `ss_${platform}.mani`),
    metadataDir,
    graphBundle: pick(`${platform}.unity3d`),
    resMetaBundle: pick('res_meta.unity3d'),
  };
}

/** 下载计划内的 bundle 到工作目录（uncensor 自定义名单，自动合并补丁链） */
export async function downloadPlatform(
  bin: string,
  root: string,
  cfg: Config,
  platform: string,
  files: string[],
  verbose: boolean,
): Promise<DownloadResult> {
  const cwd = path.join(root, cfg.workDir, 'res_data', platform);
  fs.mkdirSync(cwd, { recursive: true });
  info(`${platform}: ${files.length} bundle(s) via uncensor custom list`);

  const orphanPlans = detectOrphanPlans(root, cfg, platform, files);
  const normalFiles = files.filter((file) => !orphanPlans.has(file));

  if (normalFiles.length > 0) {
    const listPath = path.join(cwd, 'uncensor_list.json');
    fs.writeFileSync(
      listPath,
      `${JSON.stringify({ region: cfg.sourceRegion, files: normalFiles }, null, 2)}\n`,
      'utf8',
    );

    await runFetcher(
      bin,
      [
        '-s',
        `DEFAULT_REGION=${cfg.sourceRegion}`,
        '-s',
        `DEFAULT_PLATFORM=${platform}`,
        'uncensor',
        '-c',
        '-p',
        'uncensor_list.json',
        '-m',
        'false',
        '--log_level',
        'info',
      ],
      cwd,
      verbose,
    );
  }

  await mergeOrphanPlans(bin, cwd, cfg, platform, orphanPlans, verbose);

  const unpackDir = path.join(cwd, 'output', 'Uncensor', 'Resource', cfg.sourceRegion, platform);
  if (!fs.existsSync(unpackDir)) {
    throw new Error(`uncensor output dir not found: ${unpackDir}`);
  }
  return { unpackDir, downloads: 1 };
}

/** 创建目录 */
export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}
