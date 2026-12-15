import fs from 'node:fs';
import path from 'node:path';

import type { Config } from './types.js';

export const DEFAULTS: Config = {
  targetRegion: 'CN',
  sourceRegion: 'JP',
  platforms: ['win', 'and', 'ios'],
  targetsRegex: '^(char_|npc_|disc_|ui_)',
  allowRegex: '^(char_|npc_|disc_|ui_|icon-)',
  denyRegex:
    '^(shader|global|audio|level_|env_|res_meta|dorm|adventure|mathparkour|item_|equip_|fur_|fx_|mons_|cg_|font)',
  maxDepth: 3,
  workDir: 'output/work',
  metaDir: 'work',
  outputDir: 'output',
  resourceToolDir: 'ResourceTool',
  fetcherRepo: 'MakoStar/ss-resource-fetcher',
  fetcherVersion: 'latest',
};

export const CONFIG_FILE = 'ss-bucket.config.json';

/** 加载配置文件并合并默认值 */
export function loadConfig(root: string, configPath?: string): Config {
  const file = configPath ? path.resolve(root, configPath) : path.join(root, CONFIG_FILE);
  let raw: Partial<Config> = {};
  if (fs.existsSync(file)) {
    raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Config>;
  }
  return { ...DEFAULTS, ...raw };
}
