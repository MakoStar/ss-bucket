import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import type { Config } from './types.js';
import { info, step, succ } from './log.js';
import type { ReleaseAsset, ReleaseInfo } from './types.js';

/** 返回当前系统的可执行文件名 */
function exeName(): string {
  return process.platform === 'win32' ? 'ResourceFetcher.exe' : 'ResourceFetcher';
}

/** 返回当前系统的发布包后缀 */
function assetSuffix(): string {
  if (process.platform === 'win32' && process.arch === 'x64') return '-win-x64.zip';
  if (process.platform === 'linux' && process.arch === 'x64') return '-linux-x64.tar.gz';
  throw new Error(`unsupported platform for resource tool: ${process.platform}-${process.arch}`);
}

/** 组装 GitHub 请求头 */
function githubHeaders(accept: string): Record<string, string> {
  const headers: Record<string, string> = { 'User-Agent': 'ss-bucket', Accept: accept };
  const token = process.env.GITHUB_TOKEN;
  if (token) headers.Authorization = `Bearer ${token}`;
  return headers;
}

/** 读取 GitHub 发布信息 */
async function fetchRelease(cfg: Config): Promise<ReleaseInfo> {
  const base = `https://api.github.com/repos/${cfg.fetcherRepo}/releases`;
  const url = cfg.fetcherVersion === 'latest' ? `${base}/latest` : `${base}/tags/${cfg.fetcherVersion}`;
  const res = await fetch(url, { headers: githubHeaders('application/vnd.github+json') });
  if (!res.ok) throw new Error(`release api failed: ${res.status} ${url}`);
  return (await res.json()) as ReleaseInfo;
}

/** 下载发布包并校验哈希 */
async function downloadAsset(asset: ReleaseAsset, dest: string): Promise<Buffer> {
  const res = await fetch(asset.browser_download_url, {
    redirect: 'follow',
    headers: githubHeaders('application/octet-stream'),
  });
  if (!res.ok) throw new Error(`release download failed: ${res.status} ${asset.name}`);
  const data = Buffer.from(await res.arrayBuffer());
  if (asset.digest?.startsWith('sha256:')) {
    const actual = crypto.createHash('sha256').update(data).digest('hex');
    const expected = asset.digest.slice('sha256:'.length);
    if (actual !== expected) throw new Error(`sha256 mismatch for ${asset.name}`);
  }
  fs.writeFileSync(dest, data);
  return data;
}

/** 解压发布包到目标目录 */
function extractArchive(archive: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true });
  if (archive.toLowerCase().endsWith('.zip')) {
    const script = `Expand-Archive -LiteralPath '${archive.replace(/'/g, "''")}' -DestinationPath '${dest.replace(/'/g, "''")}' -Force`;
    const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf8',
    });
    if (res.error) throw res.error;
    if (res.status !== 0) throw new Error(`Expand-Archive failed: ${res.stderr || res.stdout}`);
    return;
  }
  const res = spawnSync('tar', ['-xzf', archive, '-C', dest], { encoding: 'utf8' });
  if (res.error) throw res.error;
  if (res.status !== 0) throw new Error(`tar failed: ${res.stderr || res.stdout}`);
}

/** 在解压目录中查找可执行文件 */
function findBinary(dir: string, name: string): string | null {
  const entries = fs.readdirSync(dir, { recursive: true, withFileTypes: true });
  for (const entry of entries) {
    if (entry.isFile() && entry.name === name) return path.join(entry.parentPath, entry.name);
  }
  return null;
}

/** 确保 ResourceTool 目录中存在抓取器可执行文件 */
export async function ensureFetcher(root: string, cfg: Config, update: boolean): Promise<string> {
  const exe = exeName();
  const toolDir = path.join(root, cfg.resourceToolDir);
  const bin = path.join(toolDir, exe);
  const fromEnv = process.env.RESOURCE_FETCHER_BIN;
  if (fromEnv) {
    const resolved = path.resolve(root, fromEnv);
    if (fs.existsSync(resolved)) {
      info(`using env binary ${path.relative(root, resolved)}`);
      return resolved;
    }
  }
  if (!update && fs.existsSync(bin)) {
    info(`using existing ${path.relative(root, bin)}`);
    return bin;
  }

  fs.mkdirSync(toolDir, { recursive: true });
  const release = await fetchRelease(cfg);
  const suffix = assetSuffix();
  const asset = release.assets.find((item) => item.name.endsWith(suffix));
  if (!asset) throw new Error(`release asset not found: *${suffix} in ${release.tag_name}`);
  step(`downloading ${asset.name}`);
  const archive = path.join(toolDir, asset.name);
  await downloadAsset(asset, archive);

  const staging = path.join(toolDir, '.extract');
  fs.rmSync(staging, { recursive: true, force: true });
  extractArchive(archive, staging);
  const found = findBinary(staging, exe);
  if (!found) throw new Error(`binary ${exe} not found inside ${asset.name}`);
  fs.copyFileSync(found, bin);
  if (process.platform !== 'win32') fs.chmodSync(bin, 0o755);
  fs.rmSync(staging, { recursive: true, force: true });
  fs.rmSync(archive, { recursive: true, force: true });
  fs.writeFileSync(
    path.join(toolDir, 'version.json'),
    `${JSON.stringify({ version: release.tag_name, asset: asset.name, installedAt: new Date().toISOString() }, null, 2)}\n`,
    'utf8',
  );
  succ(`installed ${path.relative(root, bin)} from ${release.tag_name}`);
  return bin;
}
