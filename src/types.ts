export interface Config {
  targetRegion: string;
  sourceRegion: string;
  platforms: string[];
  targetsRegex: string;
  allowRegex: string;
  denyRegex: string;
  maxDepth: number;
  workDir: string;
  metaDir: string;
  outputDir: string;
  resourceToolDir: string;
  fetcherRepo: string;
  fetcherVersion: string;
}

export interface CliOptions {
  platforms?: string[];
  source?: string;
  target?: string;
  config?: string;
  workDir?: string;
  metaDir?: string;
  outputDir?: string;
  skipDownload: boolean;
  updateTool: boolean;
  verbose: boolean;
  help: boolean;
}

export interface PlatformSummary {
  manifest: string;
  overlay: string;
  count: number;
  bytes: number;
  sha256: string;
}

export interface ReleaseAsset {
  name: string;
  browser_download_url: string;
  digest?: string;
  size?: number;
}

export interface ReleaseInfo {
  tag_name: string;
  assets: ReleaseAsset[];
}

export interface PreparedRegion {
  region: string;
  platform: string;
  manifestJson: string;
  rootMani: string;
  metadataDir: string;
  graphBundle: string;
  resMetaBundle: string;
}

export interface DownloadResult {
  unpackDir: string;
  downloads: number;
}

export interface OverlayResult {
  maniPath: string;
  metaManiPath: string;
}

export interface BundleGraph {
  names: string[];
  deps: Map<string, string[]>;
}

export interface AssetRoute {
  priority: number;
  assetRootPath: string;
  patternType: number;
  pattern: string;
  subdivisionLevel: number;
  presetGroup: string;
}

export interface AssetGroup {
  name: string;
  isWeakRef: number;
  cacheLimit: number;
}

export interface OverrideManifest {
  tag: string;
  paths: string[];
  topDirs: Record<string, number>;
}

export interface ResMeta {
  routes: AssetRoute[];
  groups: AssetGroup[];
  overrides: Record<string, OverrideManifest>;
}

export interface ManifestEntry {
  fileName: string;
  hash: string;
  version: number;
  additionalPath: string;
}

export type ManifestMap = Map<string, ManifestEntry>;

export interface RootRow {
  hash: string;
  size: number;
  crc: number;
}

export interface RawResource {
  FileName?: string;
  Hash?: string;
  Version?: number;
  AdditionalPath?: string;
}

export interface PlanItem {
  name: string;
  file: string;
  hash: string;
  size: number;
  crc: number;
  version: number;
  additionalPath: string;
  reason: 'target' | 'dep';
  route: string;
  hasOverride: boolean;
}

export interface PlanStats {
  targetTotal: number;
  sourceTotal: number;
  targetsMatched: number;
  closureMembers: number;
  skipSame: number;
  skipNoSource: number;
  count: number;
  bytes: number;
}

export interface PlanReport {
  platform: string;
  targetRegion: string;
  sourceRegion: string;
  targetsRegex: string;
  rules: {
    allowRegex: string;
    denyRegex: string;
    maxDepth: number;
  };
  meta: {
    graph: { target: number; source: number };
    resMeta: {
      source: { routes: number; groups: number; overrides: Record<string, number> };
      target: { routes: number; groups: number; overrides: Record<string, number> };
    };
  };
  stats: PlanStats;
  items: PlanItem[];
}

export interface ComputePlanInput {
  config: Config;
  platform: string;
  targetManifest: ManifestMap;
  sourceManifest: ManifestMap;
  targetGraph: BundleGraph;
  sourceGraph: BundleGraph;
  sourceRows: Map<string, RootRow>;
  sourceResMeta: ResMeta;
  targetResMeta: ResMeta;
}
