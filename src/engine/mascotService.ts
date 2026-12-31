import type { CinemaStatsSummary } from './familySocialService';
import type { MascotOutfitId } from '../types';

export interface MascotOutfitDef {
  id: MascotOutfitId;
  title: string;
  shortTitle: string;
  emoji: string;
  image: string;
  accent: string;
  unlockRule: string;
  quote: string;
  popcornGoal: number;
  checkUnlocked: (ctx: MascotUnlockContext) => boolean;
}

export interface MascotUnlockContext {
  stats: CinemaStatsSummary;
  popcorn: number;
  playlistsCount: number;
  nightWatchCount: number;
  eveningWatchCount: number;
}

export interface MascotOutfitStatus extends MascotOutfitDef {
  unlocked: boolean;
}

export interface MascotProgressSummary {
  popcorn: number;
  level: number;
  levelName: string;
  nextLevelPopcorn: number;
  levelProgressPct: number;
  outfits: MascotOutfitStatus[];
  unlockedCount: number;
  autoBestOutfitId: MascotOutfitId;
  isLateNight: boolean;
  lateNightTip: string;
}

export const MASCOT_OUTFITS: MascotOutfitDef[] = [
  {
    id: 'vip',
    title: '四宝影院新晋VIP',
    shortTitle: '经典红帽',
    emoji: '🍿',
    image: './icon-192.png',
    accent: '#F59E0B',
    unlockRule: '默认解锁 · 欢迎光临四宝放映室',
    quote: '爆米花准备就绪，今晚看哪部下饭综艺呀？',
    popcornGoal: 0,
    checkUnlocked: () => true,
  },
  {
    id: 'foodie',
    title: '黄金档金牌下饭王',
    shortTitle: '大厨干饭',
    emoji: '🍜',
    image: './mascots/sibao-foodie.jpg',
    accent: '#FB923C',
    unlockRule: '看完 ≥ 3 集 或 18-22点追综 ≥ 2 次 或 150 爆米花',
    quote: '饭菜刚上桌，拉面配日综，幸福感拉满！',
    popcornGoal: 150,
    checkUnlocked: (c) =>
      c.stats.finishedEpisodes >= 3 || c.eveningWatchCount >= 2 || c.popcorn >= 150,
  },
  {
    id: 'guest',
    title: '高能追综常驻嘉宾',
    shortTitle: '3D 影院VIP',
    emoji: '🕶️',
    image: './mascots/sibao-vip3d.jpg',
    accent: '#38BDF8',
    unlockRule: '累计通关 ≥ 8 集 或 350 爆米花',
    quote: '戴上 3D 眼镜、可乐爆米花满配，好戏开场！',
    popcornGoal: 350,
    checkUnlocked: (c) => c.stats.finishedEpisodes >= 8 || c.popcorn >= 350,
  },
  {
    id: 'detective',
    title: '名侦探四宝',
    shortTitle: '格纹侦探',
    emoji: '🔍',
    image: './mascots/sibao-detective.jpg',
    accent: '#D97706',
    unlockRule: '涉猎 ≥ 3 部片库 或 观影 ≥ 10 小时 或 500 爆米花',
    quote: '真相只有一个！这期笑点绝对藏不住！',
    popcornGoal: 500,
    checkUnlocked: (c) =>
      c.stats.touchedShows >= 3 || c.stats.totalSeconds >= 36000 || c.popcorn >= 500,
  },
  {
    id: 'director',
    title: '名场面金牌鉴赏官',
    shortTitle: '金牌导演',
    emoji: '🎬',
    image: './mascots/sibao-director.jpg',
    accent: '#F43F5E',
    unlockRule: '发过弹幕/评过神回/建过片单 或 650 爆米花',
    quote: 'Action！这集神回必须记入家庭影史！',
    popcornGoal: 650,
    checkUnlocked: (c) =>
      c.stats.momentsCount >= 1 ||
      c.stats.godEpisodesCount >= 1 ||
      c.playlistsCount >= 1 ||
      c.popcorn >= 650,
  },
  {
    id: 'nightowl',
    title: '深夜追综守夜人',
    shortTitle: '星空睡帽',
    emoji: '🌙',
    image: './mascots/sibao-nightowl.jpg',
    accent: '#818CF8',
    unlockRule: '22点后观看 ≥ 3 次 或 800 爆米花',
    quote: '关上灯拉上窗帘，越夜越上头，看完这集就睡～',
    popcornGoal: 800,
    checkUnlocked: (c) => c.nightWatchCount >= 3 || c.popcorn >= 800,
  },
  {
    id: 'grandmaster',
    title: '殿堂级综艺宗师',
    shortTitle: '皇家皇冠',
    emoji: '👑',
    image: './mascots/sibao-king.jpg',
    accent: '#FACC15',
    unlockRule: '通关 ≥ 25 集 或 时长 ≥ 35 小时 或 1200 爆米花',
    quote: '全片库名场面尽在掌握，封你为四宝影院之王！',
    popcornGoal: 1200,
    checkUnlocked: (c) =>
      c.stats.finishedEpisodes >= 25 || c.stats.totalSeconds >= 126000 || c.popcorn >= 1200,
  },
];

const LEVEL_STEPS = [
  { min: 0, name: 'Lv.1 影院萌新' },
  { min: 150, name: 'Lv.2 爆米花学徒' },
  { min: 350, name: 'Lv.3 下饭常客' },
  { min: 650, name: 'Lv.4 资深追综人' },
  { min: 1100, name: 'Lv.5 放映室大咖' },
  { min: 1800, name: 'Lv.6 殿堂级宗师' },
  { min: 3000, name: 'Lv.7 四宝传奇' },
];

export function computeMascotProgress(params: {
  stats: CinemaStatsSummary;
  playlistsCount: number;
  now?: Date;
}): MascotProgressSummary {
  const { stats, playlistsCount } = params;
  const now = params.now || new Date();

  const nightBucket = stats.timeBuckets.find((b) => b.key === 'night')?.count || 0;
  const dawnBucket = stats.timeBuckets.find((b) => b.key === 'dawn')?.count || 0;
  const eveningWatchCount = stats.timeBuckets.find((b) => b.key === 'evening')?.count || 0;
  const nightWatchCount = nightBucket + dawnBucket;

  // 爆米花🍿积分：每看 10 分钟 +5、完播 +20、弹幕 +25、神回打分 +30、创建片单 +30、同看默契 +15
  const popcorn =
    Math.floor(stats.totalSeconds / 600) * 5 +
    stats.finishedEpisodes * 20 +
    stats.momentsCount * 25 +
    stats.godEpisodesCount * 30 +
    playlistsCount * 30 +
    stats.sharedWatchedCount * 15;

  let levelIdx = 0;
  for (let i = 0; i < LEVEL_STEPS.length; i++) {
    if (popcorn >= LEVEL_STEPS[i].min) levelIdx = i;
  }
  const curMin = LEVEL_STEPS[levelIdx].min;
  const nextStep = LEVEL_STEPS[levelIdx + 1];
  const nextLevelPopcorn = nextStep ? nextStep.min : curMin + 1000;
  const levelProgressPct = nextStep
    ? Math.min(100, Math.max(4, Math.round(((popcorn - curMin) / Math.max(1, nextLevelPopcorn - curMin)) * 100)))
    : 100;

  const unlockCtx: MascotUnlockContext = {
    stats,
    popcorn,
    playlistsCount,
    nightWatchCount,
    eveningWatchCount,
  };

  const outfits: MascotOutfitStatus[] = MASCOT_OUTFITS.map((def) => ({
    ...def,
    unlocked: def.checkUnlocked(unlockCtx),
  }));

  // 自动推荐最佳称号（优先按行为画像匹配，再按已解锁最高档）
  let autoBestOutfitId: MascotOutfitId = 'vip';
  const unlockedList = outfits.filter((o) => o.unlocked);
  const byId = new Map(outfits.map((o) => [o.id, o]));
  if (byId.get('grandmaster')?.unlocked) autoBestOutfitId = 'grandmaster';
  else if (stats.personaTitle.includes('守夜人') && byId.get('nightowl')?.unlocked) autoBestOutfitId = 'nightowl';
  else if (stats.personaTitle.includes('鉴赏官') && byId.get('director')?.unlocked) autoBestOutfitId = 'director';
  else if (stats.personaTitle.includes('下饭王') && byId.get('foodie')?.unlocked) autoBestOutfitId = 'foodie';
  else if (unlockedList.length > 0) autoBestOutfitId = unlockedList[unlockedList.length - 1].id;

  const h = now.getHours();
  const mins = now.getMinutes();
  const isLateNight = (h === 23 && mins >= 30) || h < 5;
  const lateNightTip = isLateNight
    ? '哈欠～ 已经很晚啦，四宝戴上睡帽陪你看完这集就早点休息吧 🌙'
    : '';

  return {
    popcorn,
    level: levelIdx + 1,
    levelName: LEVEL_STEPS[levelIdx].name,
    nextLevelPopcorn,
    levelProgressPct,
    outfits,
    unlockedCount: unlockedList.length,
    autoBestOutfitId,
    isLateNight,
    lateNightTip,
  };
}

export function getMascotOutfitById(id?: MascotOutfitId): MascotOutfitDef {
  return MASCOT_OUTFITS.find((o) => o.id === id) || MASCOT_OUTFITS[0];
}

function loadImg(src: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function fmtHours(sec: number): string {
  if (sec < 60) return '0 分钟';
  if (sec < 3600) return `${Math.round(sec / 60)} 分钟`;
  const h = sec / 3600;
  return `${h >= 100 ? Math.round(h) : h.toFixed(1)} 小时`;
}

/**
 * 渲染高颜值 1080×1560 家庭/个人观影年度/月度报告长图（PNG DataURL）
 */
export async function renderCinemaReportCardPng(params: {
  period: 'year' | 'month';
  scopeLabel: string;
  username: string;
  outfit: MascotOutfitDef;
  mascot: MascotProgressSummary;
  stats: CinemaStatsSummary;
  memberCount: number;
}): Promise<string> {
  const { period, scopeLabel, username, outfit, mascot, stats, memberCount } = params;
  const W = 1080;
  const H = 1560;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 不可用');

  // 1. 深邃暗金影院渐变背景
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#0E1726');
  bg.addColorStop(0.45, '#162338');
  bg.addColorStop(1, '#0B121F');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // 柔光氛围圆晕
  const glow = ctx.createRadialGradient(W / 2, 340, 40, W / 2, 340, 420);
  glow.addColorStop(0, 'rgba(251, 191, 36, 0.24)');
  glow.addColorStop(0.6, 'rgba(245, 158, 11, 0.06)');
  glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, 800);

  // 外框细金线
  drawRoundedRect(ctx, 36, 36, W - 72, H - 72, 42);
  ctx.strokeStyle = 'rgba(253, 224, 71, 0.26)';
  ctx.lineWidth = 2.5;
  ctx.stroke();

  // 2. 顶部抬头
  const now = new Date();
  const periodTitle =
    period === 'year'
      ? `${now.getFullYear()} 四宝影院 · 年度观影报告`
      : `${now.getFullYear()}年${now.getMonth() + 1}月 四宝影院 · 月度观影报告`;

  ctx.textAlign = 'center';
  ctx.fillStyle = '#FCD34D';
  ctx.font = '800 32px "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.fillText(periodTitle, W / 2, 114);

  ctx.fillStyle = 'rgba(255, 255, 255, 0.72)';
  ctx.font = '700 24px "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.fillText(`${username} · ${scopeLabel}`, W / 2, 156);

  // 3. 四宝卡通装扮大头像
  const img = await loadImg(outfit.image);
  const avSize = 276;
  const avX = (W - avSize) / 2;
  const avY = 196;
  ctx.save();
  drawRoundedRect(ctx, avX, avY, avSize, avSize, 56);
  ctx.clip();
  if (img) {
    ctx.drawImage(img, avX, avY, avSize, avSize);
  } else {
    ctx.fillStyle = '#1E293B';
    ctx.fillRect(avX, avY, avSize, avSize);
  }
  ctx.restore();
  drawRoundedRect(ctx, avX, avY, avSize, avSize, 56);
  ctx.strokeStyle = outfit.accent;
  ctx.lineWidth = 6;
  ctx.stroke();

  // 称号大徽章
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '900 46px "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.fillText(`${outfit.emoji} ${outfit.title}`, W / 2, 540);

  ctx.fillStyle = '#FDE68A';
  ctx.font = '700 25px "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.fillText(`${mascot.levelName} · 🍿 ${mascot.popcorn} 爆米花 · 已解锁 ${mascot.unlockedCount}/${mascot.outfits.length} 套四宝装扮`, W / 2, 588);

  ctx.fillStyle = 'rgba(255, 255, 255, 0.74)';
  ctx.font = '600 23px "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.fillText(`“${outfit.quote}”`, W / 2, 632);

  // 4. 四宫格核心数据卡片
  const cards = [
    { label: '累计追综时长', value: fmtHours(stats.totalSeconds), sub: `约 ${Math.max(1, Math.round(stats.totalSeconds / 6600))} 部电影`, color: '#FCD34D' },
    { label: '已通关剧集', value: `${stats.finishedEpisodes} 集`, sub: `涉猎 ${stats.touchedShows} 部综艺`, color: '#6EE7B7' },
    { label: '神回与弹幕', value: `${stats.godEpisodesCount} / ${stats.momentsCount}`, sub: '神回收藏 · 吐槽名场面', color: '#FDA4AF' },
    {
      label: memberCount > 1 ? '家人默契同看' : '最爱看片时段',
      value: memberCount > 1 ? `${stats.sharedWatchedCount} 集` : stats.peakBucket.label,
      sub: memberCount > 1 ? `全家 ${memberCount} 位成员共享` : stats.peakBucket.range,
      color: '#7DD3FC',
    },
  ];
  const cardW = 456;
  const cardH = 152;
  const startX = 72;
  const startY = 678;
  const gap = 24;
  cards.forEach((c, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const x = startX + col * (cardW + gap);
    const y = startY + row * (cardH + gap);
    drawRoundedRect(ctx, x, y, cardW, cardH, 28);
    ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
    ctx.lineWidth = 2;
    ctx.stroke();

    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(255, 255, 255, 0.68)';
    ctx.font = '700 22px "Microsoft YaHei", "PingFang SC", sans-serif';
    ctx.fillText(c.label, x + 32, y + 46);

    ctx.fillStyle = c.color;
    ctx.font = '900 40px "Microsoft YaHei", "PingFang SC", sans-serif';
    ctx.fillText(c.value, x + 32, y + 98);

    ctx.fillStyle = 'rgba(255, 255, 255, 0.58)';
    ctx.font = '600 20px "Microsoft YaHei", "PingFang SC", sans-serif';
    ctx.fillText(c.sub, x + 32, y + 132);
  });

  // 5. 最爱综艺 Top 3
  const topY = 1044;
  drawRoundedRect(ctx, 72, topY, W - 144, 348, 30);
  ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
  ctx.fill();
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.12)';
  ctx.lineWidth = 2;
  ctx.stroke();

  ctx.textAlign = 'left';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = '800 28px "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.fillText('🏆 最爱下饭综艺 TOP 3', 108, topY + 56);

  const top3 = stats.topShows.slice(0, 3);
  const maxSec = Math.max(1, ...top3.map((s) => s.watchedSeconds));
  if (top3.length === 0) {
    ctx.fillStyle = 'rgba(255, 255, 255, 0.6)';
    ctx.font = '700 24px "Microsoft YaHei", "PingFang SC", sans-serif';
    ctx.fillText('快去挑选第一部综艺开启追更吧！', 108, topY + 140);
  } else {
    top3.forEach((s, i) => {
      const ry = topY + 108 + i * 78;
      const pct = Math.max(0.12, s.watchedSeconds / maxSec);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = '800 24px "Microsoft YaHei", "PingFang SC", sans-serif';
      const titleText = `${i + 1}. ${s.title}`.slice(0, 22);
      ctx.fillText(titleText, 108, ry);

      ctx.textAlign = 'right';
      ctx.fillStyle = '#FCD34D';
      ctx.fillText(`${fmtHours(s.watchedSeconds)} · ${s.finishedCount}集`, W - 108, ry);
      ctx.textAlign = 'left';

      // Bar background
      drawRoundedRect(ctx, 108, ry + 14, W - 216, 16, 8);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
      ctx.fill();

      const barGrad = ctx.createLinearGradient(108, 0, W - 108, 0);
      barGrad.addColorStop(0, '#FCD34D');
      barGrad.addColorStop(1, '#34D399');
      drawRoundedRect(ctx, 108, ry + 14, Math.round((W - 216) * pct), 16, 8);
      ctx.fillStyle = barGrad;
      ctx.fill();
    });
  }

  // 6. 底部落款印章
  ctx.textAlign = 'center';
  ctx.fillStyle = 'rgba(255, 255, 255, 0.52)';
  ctx.font = '700 22px "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.fillText(`四宝影院 · 家庭私人放映室  |  生成于 ${now.toLocaleDateString('zh-CN')}`, W / 2, 1468);

  return canvas.toDataURL('image/png');
}
