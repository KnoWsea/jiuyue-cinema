import type { PlaybackProgress, ShowData } from '../types';
import { isDesktopCloud, isNativeCloud, prefetchEpisodeStream, type PrefetchStreamOptions } from './cloud189';
import { collectRecentEpisodes } from './familySocialService';
import { isEpisodeWatched } from './library';

/**
 * 智能热剧本地磁盘秒开预热调度器（v2.1.1 精准 moov + 续播比例版）：
 * - 优先级 1：首页「继续观看」前 5～8 集 -> 自动落盘完整 MP4 moov（即使 2.5h～3.5h 超大 SP 8～16 MB 也全覆盖）
 *   + 按精确公式 moovEnd + (size - moovEnd) * ratio 落盘续播点后 8 MB（~15～20 秒）
 * - 优先级 2：首页「最近上新」前 5～8 集 -> 自动落盘完整 moov + 开头 ~15～20 秒
 * - 原生端走单路 4 MB 连续流式拉取（1～2 秒/集），先纯本地查盘零网络跳过，播放时自动礼让
 */

interface HotWarmTarget {
  fileId: string;
  sig: string;
  opts: PrefetchStreamOptions;
}

let activeRunSeq = 0;
const sessionWarmedSigs = new Set<string>();

export function estimateResumeRatio(positionSec: number, durationSec: number): number {
  if (!durationSec || durationSec < 30 || !positionSec || positionSec <= 12) return 0;
  // 往前多留 5 秒余量覆盖关键帧，不过度回退导致漏掉真实续播点
  const safePos = Math.max(0, positionSec - 5);
  return Math.max(0, Math.min(0.97, safePos / durationSec));
}

export function estimateResumeByteOffset(
  fileSize: number,
  positionSec: number,
  durationSec: number
): number {
  if (!fileSize || fileSize < 2 * 1024 * 1024) return 0;
  const ratio = estimateResumeRatio(positionSec, durationSec);
  if (ratio <= 0) return 0;
  return Math.floor(fileSize * ratio);
}

function buildHotWarmTargets(
  shows: Record<string, ShowData>,
  progressMap: Record<string, PlaybackProgress>
): HotWarmTarget[] {
  const targets: HotWarmTarget[] = [];
  const seenFileIds = new Set<string>();
  const isDesktop = isDesktopCloud();
  const maxContinue = isDesktop ? 8 : 4;
  const maxRecent = isDesktop ? 8 : 5;

  // 1. 「继续观看」Top N（覆盖全部在追综艺的续播点）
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
    const ratio = estimateResumeRatio(p.position, dur);
    const offsetBytes = estimateResumeByteOffset(ep.size, p.position, dur);
    if (ratio > 0.002 && offsetBytes > 1024 * 1024) {
      const bucket = Math.floor(ratio * 200);
      targets.push({
        fileId: ep.fileId,
        sig: `${ep.fileId}:res:${bucket}`,
        opts: {
          warmupOffsetBytes: offsetBytes,
          warmupResumeRatio: ratio,
          warmupResumeChunks: 16, // 8 MB ≈ 15～25 秒（外加完整自动识别的 moov 头）
          backgroundPriority: true,
          skipIfDiskCached: true,
        },
      });
    } else {
      targets.push({
        fileId: ep.fileId,
        sig: `${ep.fileId}:head:16`,
        opts: {
          warmupHeadChunks: 16, // 8 MB ≈ 15～20 秒（大 SP 自动补满完整 moov）
          backgroundPriority: true,
          skipIfDiskCached: true,
        },
      });
    }
    if (targets.length >= maxContinue) break;
  }

  // 2. 「最近上新」Top N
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
        await sleep(1800);
      } else {
        await sleep(600);
      }
    }
  })();

  return () => {
    if (mySeq === activeRunSeq) activeRunSeq++;
  };
}
