import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { crc32, readBundle } from 'unity-asset-reader';

import { DEFAULTS, loadConfig } from './config.js';
import { downloadPlatform, ensureDir, prepareRegionPlatform } from './fetcher.js';
import { extractGraph } from './graph.js';
import { fail, head, humanBytes, info, succ } from './log.js';
import { writeOverlay } from './overlay.js';
import { computePlan, readDecodedManifest, readManiMeta, readRootMani } from './plan.js';
import { parseResMeta } from './resmeta.js';
import { synthesizeManifest } from './synth.js';
import { ensureFetcher } from './tool.js';
import type { CliOptions, Config, PlatformSummary } from './types.js';

const HELP = `Usage: pnpm run pipeline --platforms win

Options:
  --platforms <list>   comma separated platforms (default: win,and,ios)
  --source <region>    source region (default: JP)
  --target <region>    target region (default: CN)
  --config <file>      config file (default: ss-bucket.config.json)
  --work-dir <dir>     fetcher cache directory (default: output/work/resources)
  --meta-dir <dir>     generated manifests directory (default: work)
  --output-dir <dir>   output directory (default: output)
  --skip-download      build manifests only, do not download bundles
  --update-tool        force download latest ResourceFetcher release binary
  --verbose            print full ResourceFetcher output
  --help               show this help`;

/** 解析命令行参数 */
function parseArgs(argv: string[]): CliOptions {
  const opts: CliOptions = { skipDownload: false, updateTool: false, verbose: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const next = (): string => {
      const value = argv[++i];
      if (value === undefined) throw new Error(`missing value for ${arg}`);
      return value;
    };
    switch (arg) {
      case '--platforms':
        opts.platforms = next()
          .split(',')
          .map((p) => p.trim().toLowerCase())
          .filter(Boolean);
        break;
      case '--source':
        opts.source = next().toUpperCase();
        break;
      case '--target':
        opts.target = next().toUpperCase();
        break;
      case '--config':
        opts.config = next();
        break;
      case '--work-dir':
        opts.workDir = next();
        break;
      case '--meta-dir':
        opts.metaDir = next();
        break;
      case '--output-dir':
        opts.outputDir = next();
        break;
      case '--skip-download':
        opts.skipDownload = true;
        break;
      case '--update-tool':
        opts.updateTool = true;
        break;
      case '--verbose':
        opts.verbose = true;
        break;
      case '--help':
      case '-h':
        opts.help = true;
        break;
      default:
        throw new Error(`unknown option: ${arg}`);
    }
  }
  return opts;
}

/** 计算 bundle 解压内容的 CRC32 */
function contentCrc32(data: Buffer): number {
  const bundle = readBundle(data);
  return crc32(Buffer.concat(bundle.files.map((file) => Buffer.from(file.data))));
}

/** 拼接覆盖表统计文本 */
function overrideText(counts: Record<string, number>): string {
  return Object.entries(counts)
    .filter(([, count]) => count > 0)
    .map(([tag, count]) => `${tag}:${count}`)
    .join(',');
}

/** 执行完整流水线 */
async function run(): Promise<void> {
  const root = process.cwd();
  const opts = parseArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(HELP);
    return;
  }

  const cfg: Config = loadConfig(root, opts.config);
  if (opts.platforms && opts.platforms.length > 0) cfg.platforms = opts.platforms;
  if (opts.source) cfg.sourceRegion = opts.source;
  if (opts.target) cfg.targetRegion = opts.target;
  if (opts.workDir) cfg.workDir = opts.workDir;
  if (opts.metaDir) cfg.metaDir = opts.metaDir;
  if (opts.outputDir) cfg.outputDir = opts.outputDir;
  const unknown = cfg.platforms.filter((p) => !DEFAULTS.platforms.includes(p));
  if (unknown.length > 0) throw new Error(`unsupported platform: ${unknown.join(',')}`);

  const bin = await ensureFetcher(root, cfg, opts.updateTool);
  head(`ss-bucket ${cfg.targetRegion} <- ${cfg.sourceRegion}`);
  info(`fetcher ${path.relative(root, bin)}`);
  info(`target ${cfg.targetRegion} source ${cfg.sourceRegion} platforms ${cfg.platforms.join(',')}`);
  info(`targets ${cfg.targetsRegex}`);

  const platforms: Record<string, PlatformSummary> = {};

  for (const platform of cfg.platforms) {
    const targetPrep = await prepareRegionPlatform(bin, root, cfg, cfg.targetRegion, platform, opts.verbose);
    const sourcePrep = await prepareRegionPlatform(bin, root, cfg, cfg.sourceRegion, platform, opts.verbose);

    // 合成当前生效的完整清单（root mani + 补丁链）
    const synthDir = path.join(root, cfg.workDir);
    const targetSynthPath = path.join(synthDir, `${cfg.targetRegion}_synth_ss_${platform}.mani`);
    const sourceSynthPath = path.join(synthDir, `${cfg.sourceRegion}_synth_ss_${platform}.mani`);
    fs.writeFileSync(targetSynthPath, synthesizeManifest(targetPrep.metadataDir, platform), 'utf8');
    fs.writeFileSync(sourceSynthPath, synthesizeManifest(sourcePrep.metadataDir, platform), 'utf8');

    const targetManifest = readDecodedManifest(targetPrep.manifestJson);
    const sourceManifest = readDecodedManifest(sourcePrep.manifestJson);
    info(`${platform}: decoded entries target ${targetManifest.size} source ${sourceManifest.size}`);

    const targetGraph = extractGraph(targetPrep.graphBundle);
    const sourceGraph = extractGraph(sourcePrep.graphBundle);
    info(
      `${platform}: asset bundle graph target ${targetGraph.names.length} source ${sourceGraph.names.length}`,
    );

    const targetResMeta = parseResMeta(targetPrep.resMetaBundle);
    const sourceResMeta = parseResMeta(sourcePrep.resMetaBundle);
    info(
      `${platform}: res_meta routes ${sourceResMeta.routes.length} groups ${sourceResMeta.groups.length} overrides ${overrideText({
        ...Object.fromEntries(Object.entries(sourceResMeta.overrides).map(([tag, m]) => [tag, m.paths.length])),
      })}`,
    );

    const sourceRows = readRootMani(sourceSynthPath);
    const targetRows = readRootMani(targetSynthPath);

    // 用合成清单剔除过期条目、补齐新资源并修正 hash
    const applySynth = (manifest: ReturnType<typeof readDecodedManifest>, rows: ReturnType<typeof readRootMani>) => {
      for (const file of [...manifest.keys()]) {
        if (!file.endsWith('.unity3d')) continue;
        const name = file.slice(0, -'.unity3d'.length);
        if (!rows.has(name)) manifest.delete(file);
      }
      for (const [name, row] of rows) {
        const file = `${name}.unity3d`;
        const existing = manifest.get(file);
        if (existing) manifest.set(file, { ...existing, hash: row.hash });
        else manifest.set(file, { fileName: file, hash: row.hash, version: 0, additionalPath: '' });
      }
    };
    applySynth(sourceManifest, sourceRows);
    applySynth(targetManifest, targetRows);
    info(`${platform}: synthesized rows target ${targetRows.size} source ${sourceRows.size}`);

    const targetMeta = readManiMeta(targetSynthPath);
    const report = computePlan({
      config: cfg,
      platform,
      targetManifest,
      sourceManifest,
      targetGraph,
      sourceGraph,
      sourceRows,
      sourceResMeta,
      targetResMeta,
    });
    info(
      `${platform}: targets ${report.stats.targetsMatched} closure ${report.stats.closureMembers} skipSame ${report.stats.skipSame} skipNoSource ${report.stats.skipNoSource} override ${report.stats.count} estimated ${humanBytes(report.stats.bytes)}`,
    );

    const resDir = path.join(root, cfg.outputDir, 'res', platform);
    const metaDir = path.resolve(root, cfg.metaDir);
    ensureDir(resDir);
    ensureDir(metaDir);

    if (!opts.skipDownload) {
      const { unpackDir } = await downloadPlatform(
        bin,
        root,
        cfg,
        platform,
        report.items.map((item) => item.file),
        opts.verbose,
      );
      let bytes = 0;
      let crcComputed = 0;
      for (const item of report.items) {
        const src = path.join(unpackDir, item.file);
        if (!fs.existsSync(src)) throw new Error(`downloaded bundle missing: ${item.file} (${src})`);
        const data = fs.readFileSync(src);
        const md5 = crypto.createHash('md5').update(data).digest('hex');
        if (md5 !== item.hash) {
          throw new Error(`md5 mismatch for ${item.file}: expected ${item.hash} actual ${md5}`);
        }
        item.size = data.length;
        if (item.crc === 0) {
          item.crc = contentCrc32(data);
          crcComputed += 1;
        }
        fs.copyFileSync(src, path.join(resDir, item.file));
        bytes += data.length;
      }
      report.stats.bytes = bytes;
      succ(
        `${platform}: ${report.items.length} md5 ok ${crcComputed} crc recomputed total ${humanBytes(bytes)}`,
      );
    }

    const overlay = writeOverlay(resDir, metaDir, platform, report.items, targetMeta);
    succ(`${platform}: wrote ${path.relative(root, overlay.maniPath)} copy ${path.relative(root, overlay.metaManiPath)}`);

    const manifestPath = path.join(metaDir, `${platform}_manifest.json`);
    const text = `${JSON.stringify(report, null, 2)}\n`;
    fs.writeFileSync(manifestPath, text, 'utf8');
    const sha256 = crypto.createHash('sha256').update(text).digest('hex');
    platforms[platform] = {
      manifest: `${cfg.metaDir}/${platform}_manifest.json`,
      overlay: `res/${platform}/ss_${platform}.mani`,
      count: report.stats.count,
      bytes: report.stats.bytes,
      sha256,
    };
    succ(`manifest ${path.relative(root, manifestPath)} entries ${report.stats.count}`);
  }

  const metaRoot = path.resolve(root, cfg.metaDir);
  ensureDir(metaRoot);
  const globalPath = path.join(metaRoot, 'index.json');
  let merged: Record<string, PlatformSummary> = {};
  if (fs.existsSync(globalPath)) {
    try {
      merged = (JSON.parse(fs.readFileSync(globalPath, 'utf8')) as { platforms?: Record<string, PlatformSummary> }).platforms ?? {};
    } catch {
      merged = {};
    }
  }
  Object.assign(merged, platforms);
  const global = {
    generatedAt: new Date().toISOString(),
    targetRegion: cfg.targetRegion,
    sourceRegion: cfg.sourceRegion,
    targetsRegex: cfg.targetsRegex,
    platforms: merged,
  };
  fs.writeFileSync(globalPath, `${JSON.stringify(global, null, 2)}\n`, 'utf8');
  succ(`index ${path.relative(root, globalPath)}`);
  head(opts.skipDownload ? 'plan only download skipped' : 'all platforms finished');
}

try {
  await run();
} catch (err) {
  fail((err as Error).message);
  process.exit(1);
}
