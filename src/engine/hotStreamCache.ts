import type { PlaybackProgress, ShowData } from '../types';
import { isDesktopCloud, isNativeCloud, prefetchEpisodeStream, type PrefetchStreamOptions } from './cloud189';
import { collectRecentEpisodes } from './familySocialService';
import { isEpisodeWatched } from './library';

/**
 * 智能热剧本地磁盘秒开预热调度器（方案 1）：
 * - 精准缓存最可能点开的 Top 10～12 集（每集 7～8 MB ≈ 15～20 秒），总占用仅 150～300 MB，重启 App 依然有效
 * - 优先级 1：首页「继续观看」前 4 集 -> 缓存前 2 MB moov 索引 + 续播位置往后 ~15～20 秒
 * - 优先级 2：首页「最近上新」前 5～8 集 -> 缓存开头 ~15～20 秒（顺带预热刚上传的天翼冷 CDN 边缘节点）
 * - 先本地查磁盘（0 网络请求），已缓存剧集毫秒跳过；播放视频时自动暂停礼让，绝不抢带宽
 */

interface HotWarmTarget {
  fileId: string;
  sig: string;
  opts: PrefetchStreamOptions;
}

let activeRunSeq = 0;
const sessionWarmedSigs = new Set<string>();

export function estimateResumeByteOffset(
  fileSize: number,
  positionSec: number,
  durationSec: number
): number {
  if (!fileSize || fileSize < 2 * 1024 * 1024) return 0;
  if (!durationSec || durationSec < 30 || !positionSec || positionSec <= 15) return 0;
  // 往前多留 12 秒余量，确保覆盖续播点前的关键帧与解码缓冲
  const safePos = Math.max(0, positionSec - 12);
  const ratio = Math.max(0, Math.min(0.96, safePos / durationSec));
  return Math.floor(fileSize * ratio);
}

function buildHotWarmTargets(
  shows: Record<string, ShowData>,
  progressMap: Record<string, PlaybackProgress>
): HotWarmTarget[] {
  const targets: HotWarmTarget[] = [];
  const seenFileIds = new Set<string>();
  const isDesktop = isDesktopCloud();
  const maxContinue = isDesktop ? 5 : 4;
  const maxRecent = isDesktop ? 8 : 5;

  // 1. 「继续观看」Top N（每部片取最近一条未看完记录）
  const entries = Object.values(progressMap)
    .filter((p) => !isEpisodeWatched(p) && p.position >= 5)
    .sort((a, b) => b.updatedAt - a.updatedAt);

  const seenRoots = new Set<string>();
  for (const p of entries) {
    if (seenRoots.has(p.rootId)) continue;
    const show = shows[p.rootId];
    if (!show) continue;
    const season =
      show.seasons.find((s) => s.key === p.seasonKey) ||
      show.seasons.find((s) => s.episodes.some((e) => e.fileId === p.fileId));
    if (!season) continue;
    const ep = season.episodes.find((e) => e.fileId === p.fileId);
    if (!ep) continue;

    seenRoots.add(p.rootId);
    if (seenFileIds.has(ep.fileId)) continue;
    seenFileIds.add(ep.fileId);

    const dur = p.duration || ep.duration || 0;
    const offsetBytes = estimateResumeByteOffset(ep.size, p.position, dur);
    if (offsetBytes > 2 * 1024 * 1024) {
      const bucket = Math.floor(offsetBytes / (2 * 1024 * 1024));
      targets.push({
        fileId: ep.fileId,
        sig: `${ep.fileId}:res:${bucket}`,
        opts: {
          warmupOffsetBytes: offsetBytes,
          warmupResumeChunks: 14, // 7 MB ≈ 15～20 秒（外加前 2 MB moov 头）
          backgroundPriority: true,
          skipIfDiskCached: true,
        },
      });
    } else {
      targets.push({
        fileId: ep.fileId,
        sig: `${ep.fileId}:head:16`,
        opts: {
          warmupHeadChunks: 16, // 8 MB ≈ 15～20 秒
          backgroundPriority: true,
          skipIfDiskCached: true,
        },
      });
    }
    if (targets.length >= maxContinue) break;
  }

  // 2. 「最近上新」Top N（让新传日综点开即秒播，并顺带把冷 CDN 边缘节点预热醒）
  const recent = collectRecentEpisodes(shows, 'upload', maxRecent + 4).items;
  let addedRecent = 0;
  for (const item of recent) {
    if (addedRecent >= maxRecent) break;
    const ep = item.episode;
    if (!ep?.fileId || seenFileIds.has(ep.fileId)) continue;
    seenFileIds.add(ep.fileId);
    targets.push({
      fileId: ep.fileId,
      sig: `${ep.fileId}:head:16`,
      opts: {
        warmupHeadChunks: 16,
        backgroundPriority: true,
        skipIfDiskCached: true,
      },
    });
    addedRecent++;
  }

  return targets;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => window.setTimeout(r, ms));
}

export function scheduleHotEpisodesWarmup(params: {
  shows: Record<string, ShowData>;
  progressMap: Record<string, PlaybackProgress>;
  isPlayingVideo: () => boolean;
}): () => void {
  if (!isNativeCloud()) return () => {};
  const mySeq = ++activeRunSeq;
  const targets = buildHotWarmTargets(params.shows, params.progressMap);
  if (!targets.length) return () => {};

  void (async () => {
    for (const t of targets) {
      if (mySeq !== activeRunSeq) return;
      if (params.isPlayingVideo()) return;
      if (sessionWarmedSigs.has(t.sig)) continue;

      const res = await prefetchEpisodeStream(t.fileId, t.opts);
      if (mySeq !== activeRunSeq) return;

      if (res.skippedDiskHit) {
        sessionWarmedSigs.add(t.sig);
        continue;
      }
      if (res.warmed) {
        sessionWarmedSigs.add(t.sig);
        // 温和间隔：给原生后台热缓存通道留出下载窗口，避免同时向天翼并发轰炸多部剧
        await sleep(2200);
      } else {
        await sleep(600);
      }
    }
  })();

  return () => {
    if (mySeq === activeRunSeq) activeRunSeq++;
  };
}
