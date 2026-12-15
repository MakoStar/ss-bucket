import fs from 'node:fs';
import path from 'node:path';

import type { OverlayResult, PlanItem } from './types.js';

/** 写出平台补丁清单并复制一份到 meta 目录 */
export function writeOverlay(
  resDir: string,
  metaDir: string,
  platform: string,
  items: PlanItem[],
  meta: Record<string, string>,
): OverlayResult {
  const maniPath = path.join(resDir, `ss_${platform}.mani`);
  fs.mkdirSync(resDir, { recursive: true });
  const lines = [
    `$RES_VER:${meta.RES_VER ?? '0'}`,
    `$CLIENT_VER:${meta.CLIENT_VER ?? '2.0.0'}`,
    `$CLIENT_VER_COMP_MODE:${meta.CLIENT_VER_COMP_MODE ?? 'TARGET'}`,
    `$GAME_VER:${meta.GAME_VER ?? '2.2.0'}`,
    '$CLEAR_EXPIRED_FILES:0',
  ];
  for (const item of items) {
    lines.push(`${item.file}|${item.hash}|${item.size}|${item.crc}|`);
  }
  fs.writeFileSync(maniPath, `${lines.join('\n')}\n`, 'utf8');

  fs.mkdirSync(metaDir, { recursive: true });
  const metaManiPath = path.join(metaDir, `ss_${platform}.mani`);
  fs.copyFileSync(maniPath, metaManiPath);
  return { maniPath, metaManiPath };
}
