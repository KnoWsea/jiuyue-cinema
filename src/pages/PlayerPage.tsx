import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronLeft,
  FastForward,
  ListVideo,
  Loader2,
  Pause,
  Play,
  RefreshCw,
  Rewind,
  SkipForward,
  Subtitles,
} from 'lucide-react';
import { Cloud189, getFileText, getPlayableUrl, isNativeCloud } from '../engine/cloud189';
import { findEpisode } from '../engine/library';
import { formatDuration } from '../engine/progressService';
import { srtToVttBlobUrl } from '../engine/subtitleParser';
import { useCinema } from '../store/useCinemaStore';

interface PlayerPageProps {
  rootId: string;
  seasonKey: string;
  fileId: string;
}

const SPEEDS = [0.75, 1, 1.25, 1.5, 2];

export const PlayerPage: React.FC<PlayerPageProps> = ({ rootId, seasonKey, fileId }) => {
  const { isTv, shows, progressMap, recordProgress, prefs, goBack, showToast } = useCinema();

  const show = shows[rootId];
  const [curFileId, setCurFileId] = useState(fileId);
  const loc = useMemo(() => (show ? findEpisode(show, seasonKey, curFileId) : null), [show, seasonKey, curFileId]);
  const episode = loc ? loc.season.episodes[loc.index] : null;
  const nextEpisode = loc && loc.index + 1 < loc.season.episodes.length ? loc.season.episodes[loc.index + 1] : null;

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [streamUrl, setStreamUrl] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [speedIdx, setSpeedIdx] = useState(1);
  const [hudVisible, setHudVisible] = useState(true);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [seekHint, setSeekHint] = useState('');
  const [subUrl, setSubUrl] = useState('');
  const [subEnabled, setSubEnabled] = useState(false);

  const resumePosRef = useRef<number>(0);
  const retriedRef = useRef<boolean>(false);
  const hudTimerRef = useRef<number | null>(null);
  const seekHintTimerRef = useRef<number | null>(null);
  const lastSavedRef = useRef<number>(0);

  // 进入全屏横屏 + 屏幕常亮，退出恢复
  useEffect(() => {
    document.body.dataset.playerActive = 'true';
    if (isNativeCloud()) {
      void Cloud189.setImmersive({ on: true }).catch(() => {});
      void Cloud189.setKeepScreenOn({ on: true }).catch(() => {});
      if (!isTv) void Cloud189.setOrientation({ mode: 'landscape' }).catch(() => {});
    }
    return () => {
      delete document.body.dataset.playerActive;
      if (isNativeCloud()) {
        void Cloud189.setImmersive({ on: false }).catch(() => {});
        void Cloud189.setKeepScreenOn({ on: false }).catch(() => {});
        if (!isTv) void Cloud189.setOrientation({ mode: 'auto' }).catch(() => {});
      }
    };
  }, [isTv]);

  const bumpHud = useCallback(() => {
    setHudVisible(true);
    if (hudTimerRef.current !== null) window.clearTimeout(hudTimerRef.current);
    hudTimerRef.current = window.setTimeout(() => {
      if (!drawerOpen) setHudVisible(false);
    }, 4200);
  }, [drawerOpen]);

  const flashHint = useCallback((text: string) => {
    setSeekHint(text);
    if (seekHintTimerRef.current !== null) window.clearTimeout(seekHintTimerRef.current);
    seekHintTimerRef.current = window.setTimeout(() => setSeekHint(''), 1400);
  }, []);

  const persistProgress = useCallback(
    (flushCloud = false) => {
      const v = videoRef.current;
      if (!v || !episode || !loc) return;
      const pos = v.currentTime || 0;
      const dur = Number.isFinite(v.duration) ? v.duration : duration;
      if (pos < 2 && !flushCloud) return;
      const finished = dur > 60 && pos / dur >= 0.96;
      recordProgress(
        {
          fileId: episode.fileId,
          rootId,
          seasonKey: loc.season.key,
          position: finished ? 0 : Math.floor(pos),
          duration: Math.floor(dur || 0),
          updatedAt: Date.now(),
          finished,
        },
        flushCloud
      );
      lastSavedRef.current = Date.now();
    },
    [duration, episode, loc, recordProgress, rootId]
  );

  const fetchStream = useCallback(
    async (targetFileId: string, resumeAt: number) => {
      setLoading(true);
      setError('');
      resumePosRef.current = resumeAt;
      try {
        const res = await getPlayableUrl(targetFileId);
        setStreamUrl(res.url);
      } catch (err) {
        setError(err instanceof Error ? err.message : '获取播放地址失败');
        setLoading(false);
      }
    },
    []
  );

  // 切集时读取历史进度并获取新 CDN 地址
  useEffect(() => {
    if (!episode) return;
    retriedRef.current = false;
    setSubEnabled(false);
    setSubUrl((old) => {
      if (old) URL.revokeObjectURL(old);
      return '';
    });
    const saved = progressMap[episode.fileId];
    const startAt = saved && !saved.finished && saved.position >= 5 ? saved.position : 0;
    void fetchStream(episode.fileId, startAt);
    bumpHud();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [episode?.fileId]);

  // 卸载时落盘进度
  useEffect(() => {
    return () => {
      persistProgress(true);
    };
  }, [persistProgress]);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      void v.play().catch(() => {});
      flashHint('继续播放');
    } else {
      v.pause();
      persistProgress(true);
      flashHint('已暂停');
    }
    bumpHud();
  }, [bumpHud, flashHint, persistProgress]);

  const seekBy = useCallback(
    (delta: number) => {
      const v = videoRef.current;
      if (!v || !Number.isFinite(v.duration)) return;
      const next = Math.max(0, Math.min(v.duration - 1, v.currentTime + delta));
      v.currentTime = next;
      setCurrentTime(next);
      flashHint(`${delta > 0 ? '+' : ''}${delta}秒 · ${formatDuration(next)}`);
      bumpHud();
    },
    [bumpHud, flashHint]
  );

  const toggleSubtitle = useCallback(async () => {
    if (!episode?.subtitleFileId) {
      showToast('本集目录未找到外挂字幕（视频可能已内嵌中文字幕）');
      return;
    }
    if (subEnabled) {
      setSubEnabled(false);
      flashHint('外挂字幕：关');
      return;
    }
    if (!subUrl) {
      try {
        const txt = await getFileText(episode.subtitleFileId);
        setSubUrl(srtToVttBlobUrl(txt));
      } catch {
        showToast('加载外挂字幕失败');
        return;
      }
    }
    setSubEnabled(true);
    flashHint('外挂字幕：开');
  }, [episode?.subtitleFileId, flashHint, showToast, subEnabled, subUrl]);

  const cycleSpeed = useCallback(() => {
    const nextIdx = (speedIdx + 1) % SPEEDS.length;
    setSpeedIdx(nextIdx);
    const rate = SPEEDS[nextIdx];
    if (videoRef.current) videoRef.current.playbackRate = rate;
    flashHint(`倍速 ${rate}x`);
    bumpHud();
  }, [bumpHud, flashHint, speedIdx]);

  // 遥控器按键接管（左右 15 秒快进退、确认键播放/暂停、上下唤出控制条/选集）
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (drawerOpen) {
        if (e.key === 'Escape' || e.key === 'Backspace' || e.key === 'GoBack') {
          e.preventDefault();
          setDrawerOpen(false);
        }
        return;
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault();
        seekBy(15);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        seekBy(-15);
      } else if (e.key === 'Enter' || e.key === ' ' || e.key === 'MediaPlayPause') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        setHudVisible(true);
        if (e.key === 'ArrowDown') setDrawerOpen(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [drawerOpen, seekBy, togglePlay]);

  if (!show || !loc || !episode) {
    return (
      <div className="fixed inset-0 z-50 bg-black text-white flex flex-col items-center justify-center gap-3">
        <div className="text-sm font-bold">未找到该集信息</div>
        <button type="button" onClick={goBack} className="bistro-btn-primary px-5 py-2 text-xs font-extrabold">
          返回
        </button>
      </div>
    );
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-black select-none overflow-hidden"
      onClick={() => {
        if (drawerOpen) setDrawerOpen(false);
        else setHudVisible((v) => !v);
      }}
    >
      <video
        ref={videoRef}
        src={streamUrl || undefined}
        playsInline
        autoPlay
        crossOrigin="anonymous"
        className="h-full w-full object-contain bg-black"
        onLoadedMetadata={(e) => {
          const v = e.currentTarget;
          setDuration(v.duration || 0);
          v.playbackRate = SPEEDS[speedIdx];
          if (resumePosRef.current > 0 && resumePosRef.current < (v.duration || 0) - 5) {
            v.currentTime = resumePosRef.current;
            flashHint(`已续播 ${formatDuration(resumePosRef.current)}`);
          }
          setLoading(false);
          void v.play().catch(() => {});
        }}
        onPlaying={() => {
          setPlaying(true);
          setLoading(false);
        }}
        onPause={() => setPlaying(false)}
        onWaiting={() => setLoading(true)}
        onTimeUpdate={(e) => {
          const v = e.currentTarget;
          setCurrentTime(v.currentTime || 0);
          if (Date.now() - lastSavedRef.current >= 10_000) {
            persistProgress(false);
          }
        }}
        onEnded={() => {
          persistProgress(true);
          if (prefs.autoNext && nextEpisode) {
            showToast(`即将连播下一集：${loc.index + 2}、${nextEpisode.title}`);
            setCurFileId(nextEpisode.fileId);
          } else {
            setHudVisible(true);
          }
        }}
        onError={() => {
          // 天翼 CDN 链接过期时自动刷新一次并在当前时间点续播
          if (!retriedRef.current && episode) {
            retriedRef.current = true;
            const at = videoRef.current?.currentTime || resumePosRef.current || 0;
            flashHint('播放地址已刷新，正在续播…');
            void fetchStream(episode.fileId, at);
          } else {
            setLoading(false);
            setError('视频播放失败（可能是网络抖动或天翼登录过期）');
          }
        }}
      >
        {subEnabled && subUrl && <track kind="subtitles" src={subUrl} srcLang="zh" label="中文字幕" default />}
      </video>

      {/* 加载中 / 报错覆盖层 */}
      {loading && !error && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2 bg-black/35 text-white">
          <Loader2 className="h-10 w-10 animate-spin text-[#D9534F]" />
          <span className="text-xs font-bold">正在加载原画视频流…</span>
        </div>
      )}

      {error && (
        <div
          className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black/80 px-6 text-center text-white"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="text-sm font-extrabold text-[#FF9D9A]">{error}</div>
          <div className="flex gap-3">
            <button
              type="button"
              onClick={() => void fetchStream(episode.fileId, currentTime)}
              className="bistro-btn-primary inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-extrabold"
            >
              <RefreshCw className="h-4 w-4" />
              重试
            </button>
            <button
              type="button"
              onClick={() => {
                persistProgress(true);
                goBack();
              }}
              className="rounded-2xl bg-white/15 px-4 py-2.5 text-xs font-extrabold text-white cursor-pointer"
            >
              返回
            </button>
          </div>
        </div>
      )}

      {/* 快进/倍速轻提示 */}
      {seekHint && (
        <div className="pointer-events-none absolute inset-x-0 top-1/4 flex justify-center">
          <div className="rounded-2xl bg-black/75 px-4 py-2 text-sm font-extrabold text-white backdrop-blur-md tabular-nums">
            {seekHint}
          </div>
        </div>
      )}

      {/* 顶底控制条 */}
      {hudVisible && !error && (
        <div
          className="absolute inset-0 flex flex-col justify-between bg-gradient-to-b from-black/75 via-transparent to-black/85 pointer-events-none"
        >
          {/* 顶栏 */}
          <div
            className="pointer-events-auto flex items-center justify-between gap-3 px-4 md:px-6 pt-4 safe-top text-white"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <button
                type="button"
                onClick={() => {
                  persistProgress(true);
                  goBack();
                }}
                className="flex h-10 w-10 items-center justify-center rounded-full bg-white/15 hover:bg-white/25 cursor-pointer shrink-0"
                aria-label="返回"
              >
                <ChevronLeft className="h-6 w-6" />
              </button>
              <div className="min-w-0">
                <div className="text-sm md:text-base font-extrabold truncate">
                  {loc.index + 1}、{episode.title}
                </div>
                <div className="text-[11px] font-bold text-white/70 truncate">
                  {show.root.name} · {loc.season.label}
                  {episode.date ? ` · ${episode.date}` : ''}
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={cycleSpeed}
                className="rounded-xl bg-white/15 hover:bg-white/25 px-3 py-2 text-xs font-extrabold tabular-nums cursor-pointer"
              >
                {SPEEDS[speedIdx]}x
              </button>
              {episode.subtitleFileId && (
                <button
                  type="button"
                  onClick={() => void toggleSubtitle()}
                  className={`rounded-xl px-3 py-2 text-xs font-extrabold inline-flex items-center gap-1 cursor-pointer ${
                    subEnabled ? 'bg-[#D9534F] text-white' : 'bg-white/15 hover:bg-white/25 text-white'
                  }`}
                >
                  <Subtitles className="h-4 w-4" />
                  字幕
                </button>
              )}
              <button
                type="button"
                onClick={() => setDrawerOpen((v) => !v)}
                className="rounded-xl bg-white/15 hover:bg-white/25 px-3 py-2 text-xs font-extrabold inline-flex items-center gap-1 cursor-pointer"
              >
                <ListVideo className="h-4 w-4" />
                选集
              </button>
            </div>
          </div>

          {/* 底部进度条与操作按钮 */}
          <div
            className="pointer-events-auto px-4 md:px-8 pb-5 safe-bottom space-y-2.5 text-white"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-3 text-xs font-extrabold tabular-nums">
              <span>{formatDuration(currentTime)}</span>
              <input
                type="range"
                min={0}
                max={duration || 1}
                step={1}
                value={Math.min(currentTime, duration || 1)}
                onChange={(e) => {
                  const t = Number(e.target.value);
                  setCurrentTime(t);
                  if (videoRef.current) videoRef.current.currentTime = t;
                  bumpHud();
                }}
                className="flex-1 accent-[#D9534F] h-1.5 cursor-pointer"
              />
              <span>{formatDuration(duration)}</span>
            </div>

            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={togglePlay}
                  className="flex h-11 w-11 items-center justify-center rounded-full bg-[#D9534F] text-white cursor-pointer"
                  aria-label={playing ? '暂停' : '播放'}
                >
                  {playing ? <Pause className="h-5 w-5" /> : <Play className="h-5 w-5 fill-current ml-0.5" />}
                </button>
                <button
                  type="button"
                  onClick={() => seekBy(-15)}
                  className="flex h-10 px-3 items-center gap-1 rounded-xl bg-white/15 hover:bg-white/25 text-xs font-extrabold cursor-pointer"
                >
                  <Rewind className="h-4 w-4" />
                  15s
                </button>
                <button
                  type="button"
                  onClick={() => seekBy(15)}
                  className="flex h-10 px-3 items-center gap-1 rounded-xl bg-white/15 hover:bg-white/25 text-xs font-extrabold cursor-pointer"
                >
                  15s
                  <FastForward className="h-4 w-4" />
                </button>
                {nextEpisode && (
                  <button
                    type="button"
                    onClick={() => {
                      persistProgress(true);
                      setCurFileId(nextEpisode.fileId);
                    }}
                    className="flex h-10 px-3.5 items-center gap-1 rounded-xl bg-white/15 hover:bg-white/25 text-xs font-extrabold cursor-pointer"
                  >
                    <SkipForward className="h-4 w-4" />
                    下一集
                  </button>
                )}
              </div>
              {isTv && <span className="text-[11px] font-bold text-white/65">←/→ 快进15s · OK 暂停 · ↓ 选集</span>}
            </div>
          </div>
        </div>
      )}

      {/* 右侧选集抽屉 */}
      {drawerOpen && (
        <div
          data-tv-modal="true"
          className="absolute inset-y-0 right-0 z-20 w-80 max-w-[85vw] bg-[#1E1410]/95 backdrop-blur-md border-l border-white/15 p-4 flex flex-col gap-3 text-white"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between">
            <div className="text-sm font-extrabold">
              {loc.season.label}（{loc.season.episodes.length} 集）
            </div>
            <button
              type="button"
              onClick={() => setDrawerOpen(false)}
              className="rounded-lg bg-white/10 px-2.5 py-1 text-xs font-bold cursor-pointer"
            >
              关闭
            </button>
          </div>
          <div className="flex-1 overflow-y-auto space-y-1.5 pr-1">
            {loc.season.episodes.map((ep, idx) => {
              const active = ep.fileId === episode.fileId;
              return (
                <button
                  key={ep.fileId}
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => {
                    persistProgress(true);
                    setCurFileId(ep.fileId);
                    setDrawerOpen(false);
                  }}
                  className={`w-full rounded-xl px-3 py-2.5 text-left transition-all cursor-pointer ${
                    active ? 'bg-[#D9534F] text-white font-extrabold' : 'bg-white/10 hover:bg-white/20 text-white/90 font-bold'
                  }`}
                >
                  <div className="text-xs line-clamp-2">
                    {idx + 1}、{ep.title}
                  </div>
                  {ep.date && <div className="mt-0.5 text-[10px] opacity-75 tabular-nums">{ep.date}</div>}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
};
