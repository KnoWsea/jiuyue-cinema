import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Award,
  BarChart3,
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  Cloud,
  Download,
  Film,
  Flame,
  Image as ImageIcon,
  Lock,
  MessageSquareHeart,
  RefreshCw,
  SlidersHorizontal,
  Sparkles,
  Star,
  Users,
  X,
} from 'lucide-react';
import { CloudImage } from '../components/CloudImage';
import { computeCinemaStats } from '../engine/familySocialService';
import { isEpisodeWatched } from '../engine/library';
import {
  computeMascotProgress,
  getMascotOutfitById,
  renderCinemaReportCardPng,
} from '../engine/mascotService';
import { CINEMA_APP_VERSION } from '../engine/otaService';
import { focusAndSmoothScrollToTop } from '../engine/tvNavigation';
import { useCinema } from '../store/useCinemaStore';
import type { MascotOutfitId } from '../types';

function formatHoursLabel(seconds: number): string {
  if (seconds < 60) return '0 分钟';
  if (seconds < 3600) return `${Math.round(seconds / 60)} 分钟`;
  const h = seconds / 3600;
  return `${h >= 100 ? Math.round(h) : h.toFixed(1)} 小时`;
}

export const StatsPage: React.FC = () => {
  const {
    isTv,
    shows,
    progressMap,
    familySocial,
    familyMembers,
    accountSession,
    availableUpdate,
    setEquippedMascotOutfit,
    syncFamilyDataNow,
    navigate,
    switchTab,
    showToast,
  } = useCinema();

  const [scope, setScope] = useState<'self' | 'family'>('self');
  const [refreshing, setRefreshing] = useState(false);
  const [reportModalOpen, setReportModalOpen] = useState(false);
  const [reportPeriod, setReportPeriod] = useState<'year' | 'month'>('year');
  const [reportDataUrl, setReportDataUrl] = useState<string>('');
  const [generatingReport, setGeneratingReport] = useState(false);
  const topBarRef = useRef<HTMLElement | null>(null);
  const topBackBtnRef = useRef<HTMLButtonElement | null>(null);

  // 投影仪「我的」返回键逻辑（与主页/详情页一致）：
  // 1. 光标不在顶部栏内或页面已下滑 -> 先平滑滚回最顶部并聚焦左上角返回按钮
  // 2. 已在顶部栏 -> 再次按返回回到片库主页
  useEffect(() => {
    if (!isTv) return;
    const win = window as unknown as { __jycModalBack?: () => boolean };
    win.__jycModalBack = () => {
      const active = document.activeElement as HTMLElement | null;
      const inTopBar = Boolean(active && topBarRef.current && topBarRef.current.contains(active));
      const pageTop = Math.max(
        window.scrollY || 0,
        document.documentElement.scrollTop || 0,
        document.body.scrollTop || 0
      );
      if ((!inTopBar || pageTop > 16) && topBackBtnRef.current) {
        focusAndSmoothScrollToTop(topBackBtnRef.current, 220);
        return true;
      }
      return false;
    };
    return () => {
      delete win.__jycModalBack;
    };
  }, [isTv]);

  const hasFamily = familyMembers.length > 0;
  const effectiveScope = hasFamily ? scope : 'self';

  const stats = useMemo(
    () =>
      computeCinemaStats({
        shows,
        progressMap,
        social: familySocial,
        familyMembers,
        scope: effectiveScope,
        selfUsernameKey: accountSession?.usernameKey,
      }),
    [accountSession?.usernameKey, effectiveScope, familyMembers, familySocial, progressMap, shows]
  );

  // 家庭成员横向对比列表
  const memberLeaderboard = useMemo(() => {
    if (!hasFamily) return [];
    const selfStats = computeCinemaStats({
      shows,
      progressMap,
      social: familySocial,
      familyMembers: [],
      scope: 'self',
      selfUsernameKey: accountSession?.usernameKey,
    });
    const list = [
      {
        username: accountSession?.username || '我',
        usernameKey: accountSession?.usernameKey || 'self',
        isSelf: true,
        totalSeconds: selfStats.totalSeconds,
        finishedEpisodes: selfStats.finishedEpisodes,
      },
      ...familyMembers.map((m) => {
        const mStats = computeCinemaStats({
          shows,
          progressMap: m.progress || {},
          social: familySocial,
          familyMembers: [],
          scope: 'self',
          selfUsernameKey: m.usernameKey,
        });
        return {
          username: m.username,
          usernameKey: m.usernameKey,
          isSelf: false,
          totalSeconds: mStats.totalSeconds,
          finishedEpisodes: mStats.finishedEpisodes,
        };
      }),
    ];
    return list.sort((a, b) => b.totalSeconds - a.totalSeconds || b.finishedEpisodes - a.finishedEpisodes);
  }, [accountSession, familyMembers, familySocial, hasFamily, progressMap, shows]);

  const maxBucketCount = Math.max(1, ...stats.timeBuckets.map((b) => b.count));
  const maxShowSec = Math.max(1, ...stats.topShows.map((s) => s.watchedSeconds));
  const unlockedBadgesCount = stats.badges.filter((b) => b.unlocked).length;
  const movieEquiv = Math.max(0, Math.round(stats.totalSeconds / (110 * 60)));

  // 额外统计：已看完总集数占整个片库的百分比
  const libraryCompletionPct =
    stats.totalLibraryEpisodes > 0
      ? Math.min(100, Math.round((stats.finishedEpisodes / stats.totalLibraryEpisodes) * 100))
      : 0;

  const selfWatchedCount = useMemo(
    () => Object.values(progressMap).filter((p) => isEpisodeWatched(p)).length,
    [progressMap]
  );

  const activePlaylistsCount = useMemo(
    () => (familySocial.playlists || []).filter((p) => !p.deleted).length,
    [familySocial.playlists]
  );

  const mascot = useMemo(
    () => computeMascotProgress({ stats, playlistsCount: activePlaylistsCount }),
    [activePlaylistsCount, stats]
  );

  const selfKey = (accountSession?.usernameKey || 'self').trim().toLowerCase();
  const savedOutfitId = familySocial.profiles?.[selfKey]?.equippedOutfitId;
  const equippedOutfit = useMemo(() => {
    const matched = savedOutfitId ? mascot.outfits.find((o) => o.id === savedOutfitId && o.unlocked) : null;
    if (matched) return matched;
    return getMascotOutfitById(mascot.autoBestOutfitId);
  }, [mascot.autoBestOutfitId, mascot.outfits, savedOutfitId]);

  const handleEquipOutfit = (id: MascotOutfitId, unlocked: boolean, title: string, unlockRule: string) => {
    if (!unlocked) {
      showToast(`「${title}」待解锁：${unlockRule}`);
      return;
    }
    setEquippedMascotOutfit(id);
    showToast(`四宝已换上「${title}」卡通装扮！`);
  };

  const generateReportCard = async (period: 'year' | 'month') => {
    setReportPeriod(period);
    setReportModalOpen(true);
    setGeneratingReport(true);
    try {
      const now = new Date();
      const sinceTs =
        period === 'month'
          ? new Date(now.getFullYear(), now.getMonth(), 1).getTime()
          : new Date(now.getFullYear(), 0, 1).getTime();
      const periodStats = computeCinemaStats({
        shows,
        progressMap,
        social: familySocial,
        familyMembers,
        scope: effectiveScope,
        selfUsernameKey: accountSession?.usernameKey,
        sinceTimestamp: sinceTs,
      });
      const fallbackStats = periodStats.totalSeconds > 0 ? periodStats : stats;
      const png = await renderCinemaReportCardPng({
        period,
        scopeLabel: effectiveScope === 'family' ? `全家 ${memberLeaderboard.length} 人共享影院` : '专属追综档案',
        username: accountSession?.username || '四宝影迷',
        outfit: equippedOutfit,
        mascot,
        stats: fallbackStats,
        memberCount: Math.max(1, memberLeaderboard.length),
      });
      setReportDataUrl(png);
    } catch {
      showToast('生成报告长图失败，请重试');
    } finally {
      setGeneratingReport(false);
    }
  };

  const handleDownloadReport = () => {
    if (!reportDataUrl) return;
    try {
      const a = document.createElement('a');
      a.href = reportDataUrl;
      a.download = `四宝影院_${reportPeriod === 'year' ? '年度' : '月度'}观影报告.png`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      showToast('已开始保存观影报告 PNG 图片！');
    } catch {
      showToast('请长按图片保存至相册');
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await syncFamilyDataNow(true);
      showToast('已同步家庭最新观影统计');
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div
      className={`mx-auto ${
        isTv ? 'max-w-6xl px-8 pt-5 pb-12' : 'max-w-md md:max-w-4xl px-4 md:px-6 pt-4 md:pt-6 pb-28 md:pb-14'
      } ${isTv ? 'space-y-3.5' : 'space-y-4'}`}
    >
      {/* 顶栏：TV 端单行宽屏高效布局，手机端舒展双行彻底不挡字 */}
      <header ref={topBarRef} className="bistro-card p-3.5 space-y-3">
        <div className="flex items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5 min-w-0 flex-1">
            {isTv && (
              <button
                ref={topBackBtnRef}
                type="button"
                data-tv-focusable="true"
                onClick={() => switchTab('home')}
                className="bistro-btn-soft flex h-9 w-9 items-center justify-center shrink-0"
                aria-label="返回片库"
              >
                <ChevronLeft className="h-5 w-5" />
              </button>
            )}
            <div className="min-w-0 flex-1">
              <h1 className="text-base sm:text-lg font-extrabold text-white flex items-center gap-1.5 leading-tight">
                <BarChart3 className="h-4 w-4 text-amber-300 shrink-0" />
                <span className="truncate">我的观影报告</span>
              </h1>
              <div className="mt-0.5 text-[11px] font-bold text-white/70 leading-snug break-all">
                {effectiveScope === 'family'
                  ? `全家 ${memberLeaderboard.length} 位成员追综总览`
                  : `${accountSession?.username || '我'} 的专属年度追综档案`}
              </div>
            </div>
          </div>

          <div data-tv-row="true" className="flex items-center gap-1.5 shrink-0">
            {isTv && hasFamily && (
              <div className="inline-flex rounded-xl bg-white/10 border border-white/15 p-0.5 gap-0.5 mr-1">
                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => setScope('self')}
                  className={`rounded-lg px-3 py-1.5 text-xs font-extrabold cursor-pointer ${
                    effectiveScope === 'self' ? 'bg-white text-[#141E2B]' : 'text-white/80 hover:bg-white/10'
                  }`}
                >
                  {accountSession?.username || '我'} 的报告
                </button>
                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => setScope('family')}
                  className={`rounded-lg px-3 py-1.5 text-xs font-extrabold cursor-pointer ${
                    effectiveScope === 'family' ? 'bg-white text-[#141E2B]' : 'text-white/80 hover:bg-white/10'
                  }`}
                >
                  家庭合集（{memberLeaderboard.length}人）
                </button>
              </div>
            )}
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => void generateReportCard('year')}
              className="bistro-btn-soft h-9 px-2.5 text-xs font-extrabold inline-flex items-center justify-center gap-1 text-amber-200 border-amber-300/35 bg-amber-400/12 whitespace-nowrap"
              title="生成年度/月度观影报告长图"
            >
              <ImageIcon className="h-3.5 w-3.5 shrink-0" />
              <span className="hidden sm:inline">生成报告图</span>
              <span className="sm:hidden">报告图</span>
            </button>
            <button
              type="button"
              data-tv-focusable="true"
              disabled={refreshing}
              onClick={() => void handleRefresh()}
              className="bistro-btn-soft h-9 px-2.5 text-xs font-extrabold inline-flex items-center justify-center gap-1 disabled:opacity-60"
              aria-label="刷新统计"
              title="刷新统计"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span className="hidden sm:inline">刷新</span>
            </button>
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => navigate({ name: 'settings' })}
              className="relative bistro-btn-soft h-9 px-2.5 sm:px-3 text-xs font-extrabold inline-flex items-center justify-center gap-1.5 text-white whitespace-nowrap"
              aria-label="账号与云盘管理"
              title="账号、云盘、分享链接与更新"
            >
              {availableUpdate && (
                <span className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full bg-white ring-2 ring-[#101A26]" />
              )}
              <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
              <span>账号云盘</span>
            </button>
          </div>
        </div>

        {!isTv && hasFamily && (
          <div
            data-tv-row="true"
            className="grid grid-cols-2 rounded-xl bg-white/8 border border-white/12 p-1 gap-1"
          >
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => setScope('self')}
              className={`rounded-lg py-1.5 text-xs font-extrabold cursor-pointer transition-colors ${
                effectiveScope === 'self'
                  ? 'bg-white text-[#141E2B] shadow-sm'
                  : 'text-white/80 hover:bg-white/10'
              }`}
            >
              {accountSession?.username || '我'} 的报告
            </button>
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => setScope('family')}
              className={`rounded-lg py-1.5 text-xs font-extrabold cursor-pointer transition-colors ${
                effectiveScope === 'family'
                  ? 'bg-white text-[#141E2B] shadow-sm'
                  : 'text-white/80 hover:bg-white/10'
              }`}
            >
              家庭合集（{memberLeaderboard.length}人）
            </button>
          </div>
        )}
      </header>

      {/* 四宝卡通装扮形象主卡 + 爆米花养成 + 4大指标 */}
      <div className={isTv ? 'grid grid-cols-12 gap-3 items-stretch' : 'space-y-4'}>
        <section
          className={`bistro-card relative overflow-hidden flex flex-col justify-center ${
            isTv ? 'col-span-5 p-3.5 gap-2' : 'p-5 gap-3'
          }`}
          style={{
            background:
              'linear-gradient(135deg, rgba(232, 146, 45, 0.24) 0%, rgba(46, 158, 107, 0.16) 52%, rgba(56, 122, 198, 0.24) 100%)',
          }}
        >
          <div
            className={`flex items-center gap-3.5 w-full ${
              isTv ? 'flex-row text-left' : 'flex-col sm:flex-row text-center sm:text-left'
            }`}
          >
            <div className="relative shrink-0">
              <img
                src={equippedOutfit.image}
                alt={equippedOutfit.title}
                draggable={false}
                className={`rounded-3xl object-cover shadow-[0_8px_24px_rgba(0,0,0,0.45)] ${
                  isTv ? 'h-20 w-20' : 'h-24 w-24 sm:h-28 sm:w-28'
                }`}
                style={{ border: `2.5px solid ${equippedOutfit.accent}` }}
              />
              <span
                className="absolute -bottom-1.5 -right-1.5 flex h-7 w-7 items-center justify-center rounded-full border-2 border-[#141F2C] text-sm shadow"
                style={{ backgroundColor: equippedOutfit.accent }}
              >
                {equippedOutfit.emoji}
              </span>
            </div>
            <div className="flex-1 min-w-0 space-y-1">
              <div className="flex flex-wrap items-center justify-center sm:justify-start gap-1.5">
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-300/20 border border-amber-300/45 px-2 py-0.5 text-[10px] font-extrabold text-amber-200">
                  <Sparkles className="h-3 w-3" />
                  <span>{mascot.levelName}</span>
                </span>
                <span className="inline-flex items-center gap-0.5 rounded-full bg-black/35 border border-white/15 px-2 py-0.5 text-[10px] font-extrabold text-amber-100 tabular-nums">
                  🍿 {mascot.popcorn} 爆米花
                </span>
              </div>
              <h2 className={`${isTv ? 'text-base' : 'text-xl sm:text-2xl'} font-extrabold text-white tracking-tight`}>
                {equippedOutfit.emoji} {equippedOutfit.title}
              </h2>
              <p className={`${isTv ? 'text-[11px] line-clamp-2' : 'text-xs'} font-bold text-white/80 leading-snug`}>
                “{equippedOutfit.quote}”
              </p>
              {/* 爆米花成长条 */}
              <div className="pt-1 space-y-0.5">
                <div className="h-1.5 w-full rounded-full bg-black/35 overflow-hidden">
                  <div
                    className="h-full rounded-full transition-all"
                    style={{
                      width: `${mascot.levelProgressPct}%`,
                      background: 'linear-gradient(90deg, #FCD34D 0%, #FB923C 100%)',
                    }}
                  />
                </div>
                <div className="flex items-center justify-between text-[10px] font-bold text-white/65 tabular-nums">
                  <span>已解锁 {mascot.unlockedCount}/{mascot.outfits.length} 套四宝卡通装扮</span>
                  <span>下一级 {mascot.nextLevelPopcorn} 🍿</span>
                </div>
              </div>
            </div>
          </div>

          {mascot.isLateNight && mascot.lateNightTip && (
            <div className="rounded-xl border border-indigo-300/40 bg-indigo-500/20 px-3 py-1.5 text-[11px] font-extrabold text-indigo-100">
              {mascot.lateNightTip}
            </div>
          )}
        </section>

        <section className={isTv ? 'col-span-7 grid grid-cols-4 gap-2.5' : 'grid grid-cols-2 sm:grid-cols-4 gap-3'}>
          <div className={`bistro-card space-y-1 ${isTv ? 'p-3' : 'p-3.5'}`}>
            <div className="flex items-center gap-1 text-[11px] font-bold text-white/65">
              <Clock className="h-3.5 w-3.5 text-sky-300 shrink-0" />
              <span className="truncate">累计观影时长</span>
            </div>
            <div className={`${isTv ? 'text-base' : 'text-lg sm:text-xl'} font-extrabold text-white tabular-nums`}>
              {formatHoursLabel(stats.totalSeconds)}
            </div>
            <div className="text-[10px] font-bold text-white/55 tabular-nums truncate">
              {movieEquiv > 0 ? `约 ${movieEquiv} 部电影` : '精彩刚开始'}
            </div>
          </div>

          <div className={`bistro-card space-y-1 ${isTv ? 'p-3' : 'p-3.5'}`}>
            <div className="flex items-center gap-1 text-[11px] font-bold text-white/65">
              <Film className="h-3.5 w-3.5 text-emerald-300 shrink-0" />
              <span className="truncate">已通关集数</span>
            </div>
            <div className={`${isTv ? 'text-base' : 'text-lg sm:text-xl'} font-extrabold text-white tabular-nums`}>
              {stats.finishedEpisodes} 集
            </div>
            <div className="text-[10px] font-bold text-white/55 tabular-nums truncate">
              在追 {stats.inProgressEpisodes} · {libraryCompletionPct}%
            </div>
          </div>

          <div className={`bistro-card space-y-1 ${isTv ? 'p-3' : 'p-3.5'}`}>
            <div className="flex items-center gap-1 text-[11px] font-bold text-white/65">
              <Star className="h-3.5 w-3.5 text-amber-300 shrink-0" />
              <span className="truncate">神回 &amp; 吐槽</span>
            </div>
            <div className={`${isTv ? 'text-base' : 'text-lg sm:text-xl'} font-extrabold text-white tabular-nums`}>
              {stats.godEpisodesCount} 神回
            </div>
            <div className="text-[10px] font-bold text-white/55 tabular-nums truncate">
              {stats.momentsCount} 条高能弹幕
            </div>
          </div>

          <div className={`bistro-card space-y-1 ${isTv ? 'p-3' : 'p-3.5'}`}>
            <div className="flex items-center gap-1 text-[11px] font-bold text-white/65">
              <Flame className="h-3.5 w-3.5 text-rose-300 shrink-0" />
              <span className="truncate">黄金时段</span>
            </div>
            <div className={`${isTv ? 'text-sm' : 'text-base sm:text-lg'} font-extrabold text-white truncate`}>
              {stats.peakBucket.count > 0 ? stats.peakBucket.label : '待解锁'}
            </div>
            <div className="text-[10px] font-bold text-white/55 tabular-nums truncate">
              {stats.peakBucket.count > 0
                ? `${stats.peakBucket.range} · ${stats.peakBucket.pct}%`
                : '看几集解锁'}
            </div>
          </div>
        </section>
      </div>

      {/* 中部主体：TV 端左右分栏（左 7 列最爱片库榜 + 右 5 列看片时段与家人默契榜），彻底告别 600px 超长空滑 */}
      <div className={isTv ? 'grid grid-cols-12 gap-3 items-start' : 'space-y-4'}>
        {/* 最爱综艺 / 影片 Top 排行 */}
        <section className={`bistro-card space-y-2.5 ${isTv ? 'col-span-7 p-3.5' : 'p-4'}`}>
          <div className="flex items-center justify-between gap-2">
            <h3 className="text-sm sm:text-base font-extrabold text-white flex items-center gap-1.5">
              <Award className="h-4 w-4 text-amber-300" />
              <span>最爱片库排行榜</span>
            </h3>
            <span className="text-[11px] font-bold text-white/60 tabular-nums">
              共涉猎 {stats.touchedShows} 部片库
            </span>
          </div>

          {stats.topShows.length === 0 ? (
            <div className="rounded-2xl border border-white/10 bg-white/5 p-5 text-center text-xs font-bold text-white/65">
              还没有观看记录，回片库点一集开刷吧！
            </div>
          ) : (
            <div className="space-y-2">
              {stats.topShows.map((item, idx) => {
                const barPct = Math.max(8, Math.round((item.watchedSeconds / maxShowSec) * 100));
                const rankColors = [
                  'bg-amber-400 text-[#18222F]',
                  'bg-slate-200 text-[#18222F]',
                  'bg-amber-700 text-white',
                ];
                return (
                  <button
                    key={item.rootId}
                    type="button"
                    data-tv-focusable="true"
                    onClick={() => navigate({ name: 'show', rootId: item.rootId })}
                    className={`tv-row-btn w-full flex items-center gap-2.5 rounded-2xl border border-white/12 bg-white/6 hover:bg-white/12 text-left cursor-pointer ${
                      isTv ? 'p-2' : 'p-2.5 gap-3'
                    }`}
                  >
                    <span
                      className={`flex h-6 w-6 sm:h-7 sm:w-7 shrink-0 items-center justify-center rounded-xl text-xs font-extrabold tabular-nums ${
                        rankColors[idx] || 'bg-white/15 text-white'
                      }`}
                    >
                      {idx + 1}
                    </span>
                    <div
                      className={`shrink-0 overflow-hidden rounded-xl bg-[#141F2C] border border-white/15 ${
                        isTv ? 'h-10 w-14' : 'h-12 w-16'
                      }`}
                    >
                      <CloudImage
                        fileId={item.posterFileId || item.fanartFileId}
                        directUrl={item.fallbackImage}
                        alt={item.title}
                        className="h-full w-full object-cover"
                        placeholder={<Film className="h-5 w-5 text-white/40" />}
                      />
                    </div>
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs sm:text-sm font-extrabold text-white truncate">
                          {item.title}
                        </span>
                        <span className="shrink-0 text-xs font-extrabold text-amber-200 tabular-nums">
                          {formatHoursLabel(item.watchedSeconds)}
                        </span>
                      </div>
                      <div className="h-1.5 w-full rounded-full bg-white/12 overflow-hidden">
                        <div
                          className="h-full rounded-full"
                          style={{
                            width: `${barPct}%`,
                            background: 'linear-gradient(90deg, #FCD34D 0%, #6EE7B7 100%)',
                          }}
                        />
                      </div>
                      <div className="text-[10px] font-bold text-white/65 tabular-nums">
                        已通关 {item.finishedCount} 集 · 看过 {item.touchedCount}/{item.totalEpisodes} 集
                      </div>
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </section>

        {/* 看片时段分布 + 家庭默契榜 */}
        <div
          className={
            isTv
              ? 'col-span-5 space-y-3'
              : `grid gap-4 ${hasFamily ? 'md:grid-cols-2' : 'grid-cols-1'}`
          }
        >
          <section className={`bistro-card ${isTv ? 'p-3.5 space-y-2' : 'p-4 space-y-3'}`}>
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-extrabold text-white flex items-center gap-1.5">
                <Clock className="h-4 w-4 text-sky-300" />
                <span>看片时段偏好</span>
              </h3>
              <span className="text-[10.5px] font-bold text-white/60">按最近观看时间</span>
            </div>
            <div className={isTv ? 'space-y-1.5' : 'space-y-2.5'}>
              {stats.timeBuckets.map((b) => {
                const barPct = b.count > 0 ? Math.max(8, Math.round((b.count / maxBucketCount) * 100)) : 0;
                const isPeak = b.key === stats.peakBucket.key && b.count > 0;
                return (
                  <div key={b.key} className="space-y-0.5">
                    <div className="flex items-center justify-between text-[11px] font-bold">
                      <span className={isPeak ? 'text-amber-200 font-extrabold' : 'text-white/85'}>
                        {b.label} <span className="text-white/50 font-medium">({b.range})</span>
                      </span>
                      <span className="tabular-nums text-white/75">
                        {b.count} 集 · {b.pct}%
                      </span>
                    </div>
                    <div className="h-1.5 w-full rounded-full bg-white/10 overflow-hidden">
                      <div
                        className={`h-full rounded-full ${
                          isPeak ? 'bg-amber-300' : 'bg-sky-300/75'
                        }`}
                        style={{ width: `${barPct}%` }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </section>

          {hasFamily && (
            <section className={`bistro-card ${isTv ? 'p-3.5 space-y-2' : 'p-4 space-y-3'}`}>
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-extrabold text-white flex items-center gap-1.5">
                  <Users className="h-4 w-4 text-emerald-300" />
                  <span>家人追综默契榜</span>
                </h3>
                <span className="text-[11px] font-extrabold text-emerald-300 tabular-nums">
                  共同看完 {stats.sharedWatchedCount} 集
                </span>
              </div>

              <div className="space-y-1.5">
                {memberLeaderboard.map((m, idx) => (
                  <div
                    key={m.usernameKey}
                    className={`flex items-center justify-between gap-2 rounded-2xl border px-3 ${
                      isTv ? 'py-2' : 'py-2.5'
                    } ${
                      m.isSelf
                        ? 'border-emerald-300/40 bg-emerald-400/12'
                        : 'border-white/12 bg-white/6'
                    }`}
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-white/15 text-[11px] font-extrabold text-white">
                        {idx === 0 ? '👑' : idx + 1}
                      </span>
                      <div className="min-w-0">
                        <div className="text-xs font-extrabold text-white truncate">
                          {m.username}
                          {m.isSelf ? '（我）' : ''}
                        </div>
                        <div className="text-[10px] font-bold text-white/65 tabular-nums">
                          已通关 {m.finishedEpisodes} 集
                        </div>
                      </div>
                    </div>
                    <div className="text-xs font-extrabold text-amber-200 tabular-nums shrink-0">
                      {formatHoursLabel(m.totalSeconds)}
                    </div>
                  </div>
                ))}
              </div>

              {!isTv && selfWatchedCount > 0 && (
                <div className="rounded-xl bg-white/6 border border-white/10 px-3 py-2 text-[11px] font-bold text-white/75 flex items-center gap-1.5">
                  <MessageSquareHeart className="h-3.5 w-3.5 text-rose-300 shrink-0" />
                  <span>
                    在片库详情页可一键筛选「两人都没看过」的集数，一起窝投影仪不踩雷！
                  </span>
                </div>
              )}
            </section>
          )}
        </div>
      </div>

      {/* 四宝称号与卡通装扮衣橱（点选任意已解锁称号即可切换佩戴对应的卡通装扮形象） */}
      <section className={`bistro-card ${isTv ? 'p-3.5 space-y-2.5' : 'p-4 space-y-3'}`}>
        <div className="flex items-center justify-between gap-2">
          <div>
            <h3 className="text-sm sm:text-base font-extrabold text-white flex items-center gap-1.5">
              <Sparkles className="h-4 w-4 text-amber-300" />
              <span>四宝卡通装扮衣橱 &amp; 称号佩戴</span>
            </h3>
            <div className="text-[10.5px] font-bold text-white/60">
              追综、发弹幕、评神回自动攒爆米花解锁装扮，点任意已解锁卡通形象即可换装展示
            </div>
          </div>
          <span className="shrink-0 text-[11px] font-extrabold text-amber-200 tabular-nums">
            {mascot.unlockedCount}/{mascot.outfits.length} 已解锁
          </span>
        </div>

        <div
          data-tv-row="true"
          className={
            isTv
              ? 'grid grid-cols-7 gap-2'
              : 'grid grid-cols-2 sm:grid-cols-4 md:grid-cols-7 gap-2.5'
          }
        >
          {mascot.outfits.map((outfit) => {
            const active = equippedOutfit.id === outfit.id;
            return (
              <button
                key={outfit.id}
                type="button"
                data-tv-focusable="true"
                onClick={() => handleEquipOutfit(outfit.id, outfit.unlocked, outfit.title, outfit.unlockRule)}
                className={`relative rounded-2xl border p-2 text-center transition-all cursor-pointer flex flex-col items-center gap-1.5 ${
                  active
                    ? 'border-amber-300 bg-amber-400/20 ring-1 ring-amber-300/60 shadow-lg'
                    : outfit.unlocked
                      ? 'border-white/16 bg-white/7 hover:bg-white/14'
                      : 'border-white/10 bg-white/4 opacity-70'
                }`}
              >
                <div className="relative w-full aspect-square max-w-[96px] overflow-hidden rounded-2xl bg-[#101A26]">
                  <img
                    src={outfit.image}
                    alt={outfit.title}
                    draggable={false}
                    className={`h-full w-full object-cover ${outfit.unlocked ? '' : 'grayscale brightness-50'}`}
                  />
                  {active && (
                    <span className="absolute right-1 top-1 flex h-5 w-5 items-center justify-center rounded-full bg-amber-300 text-[#141E2B] shadow">
                      <Check className="h-3 w-3" strokeWidth={3} />
                    </span>
                  )}
                  {!outfit.unlocked && (
                    <span className="absolute inset-0 flex items-center justify-center bg-black/35 text-white/90">
                      <Lock className="h-5 w-5" />
                    </span>
                  )}
                </div>
                <div className="text-[11px] font-extrabold text-white leading-tight line-clamp-1">
                  {outfit.emoji} {outfit.shortTitle}
                </div>
                <div
                  className={`rounded-full px-1.5 py-0.5 text-[9.5px] font-extrabold leading-none ${
                    active
                      ? 'bg-amber-300 text-[#141E2B]'
                      : outfit.unlocked
                        ? 'bg-emerald-500/25 text-emerald-200'
                        : 'bg-white/10 text-white/60'
                  }`}
                >
                  {active ? '佩戴中' : outfit.unlocked ? '点击换装' : `${outfit.popcornGoal}🍿解锁`}
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* 搞搞 & 九月成就徽章墙（每枚徽章均可遥控器聚焦点选，按确认可查看解锁条件与进度） */}
      <section className={`bistro-card ${isTv ? 'p-3.5 space-y-2' : 'p-4 space-y-3'}`}>
        <div className="flex items-center justify-between">
          <h3 className="text-sm sm:text-base font-extrabold text-white">搞搞 &amp; 九月成就徽章</h3>
          <span className="text-[11px] font-extrabold text-amber-200 tabular-nums">
            已解锁 {unlockedBadgesCount}/{stats.badges.length}
          </span>
        </div>

        <div
          className={isTv ? 'grid grid-cols-4 lg:grid-cols-8 gap-2' : 'grid grid-cols-2 sm:grid-cols-4 gap-2.5'}
        >
          {stats.badges.map((b) => (
            <button
              key={b.id}
              type="button"
              data-tv-focusable="true"
              onClick={() =>
                showToast(
                  `${b.emoji} ${b.title}：${b.desc}（${b.unlocked ? '已达成 ✓' : `进度 ${b.progressText}`}）`
                )
              }
              className={`rounded-2xl border text-center cursor-pointer flex flex-col items-center justify-center ${
                isTv ? 'p-2 space-y-0.5' : 'p-3 space-y-1'
              } ${
                b.unlocked
                  ? 'border-amber-300/45 bg-amber-400/14'
                  : 'border-white/10 bg-white/4 opacity-70'
              }`}
            >
              <div className={isTv ? 'text-lg leading-none' : 'text-2xl leading-none'}>{b.emoji}</div>
              <div className="text-[11px] font-extrabold text-white pt-0.5 truncate max-w-full">{b.title}</div>
              {!isTv && <div className="text-[10px] font-bold text-white/70 leading-snug">{b.desc}</div>}
              <div
                className={`inline-block rounded-full px-1.5 py-0.5 text-[9.5px] font-extrabold tabular-nums ${
                  b.unlocked ? 'bg-emerald-500/30 text-emerald-200' : 'bg-white/10 text-white/60'
                }`}
              >
                {b.unlocked ? '已达成 ✓' : b.progressText}
              </div>
            </button>
          ))}
        </div>
      </section>

      {/* 手机/桌面底部辅助管理入口（TV 端顶栏已有「账号云盘」直达按钮，避免底部远距离跳跃滚屏） */}
      {!isTv && (
        <button
          type="button"
          data-tv-focusable="true"
          onClick={() => navigate({ name: 'settings' })}
          className="bistro-card w-full p-3.5 flex items-center justify-between gap-3 text-left cursor-pointer hover:bg-white/14 transition-colors"
        >
          <div className="flex items-center gap-2.5 min-w-0">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-white/12 border border-white/18 text-white/90">
              <Cloud className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <div className="text-sm font-extrabold text-white flex items-center gap-2">
                <span>账号、云盘与分享管理</span>
                {availableUpdate && (
                  <span className="rounded-full bg-emerald-400/25 border border-emerald-300/50 px-2 py-0.5 text-[10px] font-extrabold text-emerald-200">
                    有新版
                  </span>
                )}
              </div>
              <div className="text-[11px] font-bold text-white/65 truncate tabular-nums">
                四宝影院 v{CINEMA_APP_VERSION} · 账号切换、天翼云盘 30 天有效期、分享链接与检查更新
              </div>
            </div>
          </div>
          <ChevronRight className="h-4 w-4 text-white/60 shrink-0" />
        </button>
      )}

      {/* 🖼️ 年度 / 月度观影报告长图预览与导出弹窗 */}
      {reportModalOpen && (
        <div
          data-tv-modal="true"
          className="fixed inset-0 z-[75] flex items-center justify-center p-4"
          style={{ backgroundColor: 'rgba(8, 14, 24, 0.84)' }}
          onClick={() => setReportModalOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-[28px] border border-white/22 p-4 sm:p-5 text-white shadow-2xl backdrop-blur-xl flex flex-col max-h-[92vh] space-y-3"
            style={{ backgroundColor: 'rgba(15, 24, 38, 0.97)' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="inline-flex rounded-xl bg-white/10 border border-white/15 p-0.5 gap-0.5">
                <button
                  type="button"
                  onClick={() => void generateReportCard('year')}
                  className={`rounded-lg px-3 py-1 text-xs font-extrabold cursor-pointer ${
                    reportPeriod === 'year' ? 'bg-amber-300 text-[#141E2B]' : 'text-white/80'
                  }`}
                >
                  年度报告
                </button>
                <button
                  type="button"
                  onClick={() => void generateReportCard('month')}
                  className={`rounded-lg px-3 py-1 text-xs font-extrabold cursor-pointer ${
                    reportPeriod === 'month' ? 'bg-amber-300 text-[#141E2B]' : 'text-white/80'
                  }`}
                >
                  本月报告
                </button>
              </div>
              <div className="flex items-center gap-1.5">
                {reportDataUrl && !isTv && (
                  <button
                    type="button"
                    onClick={handleDownloadReport}
                    className="bistro-btn-primary inline-flex items-center gap-1 px-3 py-1.5 text-xs font-extrabold"
                  >
                    <Download className="h-3.5 w-3.5" />
                    <span>保存图片</span>
                  </button>
                )}
                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => setReportModalOpen(false)}
                  className="bistro-btn-soft flex h-8 w-8 items-center justify-center"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto flex items-center justify-center rounded-2xl bg-black/40 p-2">
              {generatingReport ? (
                <div className="py-16 text-xs font-bold text-white/75">正在绘制高清观影报告海报…</div>
              ) : reportDataUrl ? (
                <img
                  src={reportDataUrl}
                  alt="四宝影院观影报告"
                  className="w-full max-w-[360px] rounded-2xl shadow-xl border border-amber-300/25"
                />
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
