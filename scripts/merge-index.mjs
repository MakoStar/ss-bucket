import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const root = process.cwd()
const workDir = path.join(root, 'work')
const platforms = ['win', 'and', 'ios']

/** 计算文件 sha256 */
function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
}

/** 合并已上传平台的 manifest 汇总 */
function mergeIndex() {
  const out = {
    generatedAt: new Date().toISOString(),
    targetRegion: 'CN',
    sourceRegion: 'JP',
    targetsRegex: '^(char_|npc_|disc_|ui_)',
    platforms: {},
  }
  const ready = []
  for (const platform of platforms) {
    const manifestFile = path.join(workDir, `${platform}_manifest.json`)
    if (!fs.existsSync(manifestFile)) continue
    const report = JSON.parse(fs.readFileSync(manifestFile, 'utf8'))
    out.platforms[platform] = {
      manifest: `work/${platform}_manifest.json`,
      overlay: `res/${platform}/ss_${platform}.mani`,
      count: report.stats.count,
      bytes: report.stats.bytes,
      sha256: sha256(manifestFile),
    }
    ready.push(platform)
  }
  fs.writeFileSync(path.join(workDir, 'index.json'), `${JSON.stringify(out, null, 2)}\n`)
  console.log(`merged index platforms ${ready.join(' ')}`)
}

mergeIndex()
