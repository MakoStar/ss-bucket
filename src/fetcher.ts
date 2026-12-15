import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import type { Config } from './types.js';
import { drain, info, step } from './log.js';
import type { DownloadResult, PreparedRegion } from './types.js';

/** 执行抓取器命令并返回输出 */
function runFetcher(bin: string, args: string[], cwd: string, verbose: boolean): string {
  fs.mkdirSync(cwd, { recursive: true });
  const res = spawnSync(bin, args, {
    cwd,
    encoding: 'utf8',
    maxBuffer: 128 * 1024 * 1024,
    env: { ...process.env, NO_COLOR: '1' },
  });
  const output = `${res.stdout ?? ''}${res.stderr ?? ''}`;
  if (verbose && output) process.stdout.write(output);
  if (res.error) throw res.error;
  if (res.status !== 0) {
    const tail = drain(output).split(/\r?\n/).slice(-30).join('\n');
    throw new Error(`ResourceFetcher failed (exit ${res.status}) args=${args.join(' ')}\n${tail}`);
  }
  return output;
}

/** 组装抓取器基础参数 */
function metaArgs(region: string, platform: string, patterns: string[]): string[] {
  return [
    '-s',
    `DEFAULT_REGION=${region}`,
    '-s',
    `DEFAULT_PLATFORM=${platform}`,
    '-s',
    'PATCH_UPDATE_TAG.PATCH_TAGS=[]',
    '-s',
    'TASK.CLIENT.FLAGS.OP.FILTER_OUTDATED_PATCH=false',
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

/** 抓取单个区服和平台的清单与元数据 */
export function prepareRegionPlatform(
  bin: string,
  root: string,
  cfg: Config,
  region: string,
  platform: string,
  verbose: boolean,
): PreparedRegion {
  const cwd = path.join(root, cfg.workDir, 'res_meta', region, platform);
  const patterns = [
    `(?:^${escapeRegex(`${platform}.unity3d`)}$)`,
    `(?:^${escapeRegex('res_meta.unity3d')}$)`,
    `(?:^${escapeRegex(`ss_${platform}.mani`)}$)`,
  ];
  step(`${region} ${platform}: syncing manifest, graph bundle and res_meta`);
  runFetcher(bin, metaArgs(region, platform, patterns), cwd, verbose);
  const out = path.join(cwd, 'output');
  return {
    region,
    platform,
    manifestJson: path.join(out, 'Manifest', region, `${platform}_resource_manifest.json`),
    rootMani: path.join(out, 'Metadata', region, platform, `ss_${platform}.mani`),
    graphBundle: path.join(out, 'Unpack', region, platform, `${platform}.unity3d`),
    resMetaBundle: path.join(out, 'Unpack', region, platform, 'res_meta.unity3d'),
  };
}

/** 拆分下载正则避免参数过长 */
function chunkPatterns(files: string[], maxLength = 14000): string[][] {
  const groups: string[][] = [];
  let current: string[] = [];
  let length = 0;
  for (const file of files) {
    const pattern = `(?:^${escapeRegex(file)}$)`;
    if (current.length > 0 && length + pattern.length + 3 > maxLength) {
      groups.push(current);
      current = [];
      length = 0;
    }
    current.push(pattern);
    length += pattern.length + 3;
  }
  if (current.length > 0) groups.push(current);
  return groups;
}

/** 下载计划内的 bundle 到工作目录 */
export function downloadPlatform(
  bin: string,
  root: string,
  cfg: Config,
  platform: string,
  files: string[],
  verbose: boolean,
): DownloadResult {
  const cwd = path.join(root, cfg.workDir, 'res_data', platform);
  const chunks = chunkPatterns(files);
  info(`${platform}: ${files.length} bundle(s) in ${chunks.length} fetcher batch(es)`);
  const maniPattern = `(?:^${escapeRegex(`ss_${platform}.mani`)}$)`;
  for (let i = 0; i < chunks.length; i++) {
    const patterns = [...chunks[i], maniPattern];
    runFetcher(bin, metaArgs(cfg.sourceRegion, platform, patterns), cwd, verbose);
    info(`${platform}: batch ${i + 1}/${chunks.length} done`);
  }
  const unpackDir = path.join(cwd, 'output', 'Unpack', cfg.sourceRegion, platform);
  if (!fs.existsSync(unpackDir)) {
    throw new Error(`fetcher unpack dir not found: ${unpackDir}`);
  }
  return { unpackDir, downloads: chunks.length };
}

/** 创建目录 */
export function ensureDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
}
