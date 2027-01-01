import React, { useCallback, useEffect, useRef, useState } from 'react';

export type OpeningSplashVariant =
  | 'curtain_couple'
  | 'curtain_clapper'
  | 'curtain_projector'
  | 'film_countdown';

export const OPENING_SPLASH_VARIANTS: OpeningSplashVariant[] = [
  'curtain_couple',
  'curtain_clapper',
  'curtain_projector',
  'film_countdown',
];

const LAST_SPLASH_KEY = 'jyc_last_splash_variant_v1';

/**
 * 从 4 款纯画面电影片头中随机挑选一款（保证连续两次冷启动不重复同一款）
 */
export function pickRandomSplashVariant(): OpeningSplashVariant {
  let prev: string | null = null;
  try {
    prev = localStorage.getItem(LAST_SPLASH_KEY);
  } catch {
    // ignore
  }
  const pool = OPENING_SPLASH_VARIANTS.filter((v) => v !== prev);
  const chosen = pool[Math.floor(Math.random() * pool.length)] || OPENING_SPLASH_VARIANTS[0];
  try {
    localStorage.setItem(LAST_SPLASH_KEY, chosen);
  } catch {
    // ignore
  }
  return chosen;
}

const clamp = (v: number, a = 0, b = 1) => Math.max(a, Math.min(b, v));
const easeOutCubic = (x: number) => 1 - Math.pow(1 - clamp(x), 3);
const easeOutBack = (x: number) => {
  const t = clamp(x);
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
};
const easeInOutCubic = (x: number) => {
  const t = clamp(x);
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
};

/**
 * 兼容老旧安卓投影仪 WebView（Chrome < 99 无原生 ctx.roundRect）的圆角矩形路径辅助函数
 */
function roundedRectPath(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  radii: number | [number, number, number, number]
): void {
  let tl: number, tr: number, br: number, bl: number;
  if (typeof radii === 'number') {
    tl = tr = br = bl = radii;
  } else {
    [tl, tr, br, bl] = radii;
  }
  const maxR = Math.min(w / 2, h / 2);
  tl = Math.min(tl, maxR);
  tr = Math.min(tr, maxR);
  br = Math.min(br, maxR);
  bl = Math.min(bl, maxR);

  ctx.beginPath();
  ctx.moveTo(x + tl, y);
  ctx.lineTo(x + w - tr, y);
  if (tr > 0) ctx.quadraticCurveTo(x + w, y, x + w, y + tr);
  ctx.lineTo(x + w, y + h - br);
  if (br > 0) ctx.quadraticCurveTo(x + w, y + h, x + w - br, y + h);
  ctx.lineTo(x + bl, y + h);
  if (bl > 0) ctx.quadraticCurveTo(x, y + h, x, y + h - bl);
  ctx.lineTo(x, y + tl);
  if (tl > 0) ctx.quadraticCurveTo(x, y, x + tl, y);
  ctx.closePath();
}

const DUST_MOTES = Array.from({ length: 36 }, (_, i) => ({
  x: ((i * 73) % 100) / 100,
  y: ((i * 41) % 100) / 100,
  r: 0.9 + (i % 4) * 0.6,
  vx: ((i % 2 === 0 ? 1 : -1) * (2.5 + (i % 5))) / 100,
  vy: (-3.5 - (i % 6)) / 100,
  ph: i * 0.7,
}));

const SPARK_BURST = Array.from({ length: 16 }, (_, i) => ({
  a: (i / 16) * Math.PI * 2 + 0.15,
  spd: 36 + ((i * 29) % 44),
  r: 1.8 + (i % 3) * 0.9,
}));

/**
 * 预烘焙幕布贴图（深夜丝绒红幕 / 白天日光香槟麻幕，各仅创建 1 次，避免每帧重复分配渐变导致移动端掉帧）
 */
function buildCurtainSprite(isLight: boolean): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  const c = document.createElement('canvas');
  c.width = 224;
  c.height = 16;
  const gctx = c.getContext('2d');
  if (!gctx) return null;
  const folds = 7;
  const fw = c.width / folds;
  for (let i = 0; i < folds; i++) {
    const fx = i * fw;
    const g = gctx.createLinearGradient(fx, 0, fx + fw, 0);
    if (isLight) {
      g.addColorStop(0, '#cfc3b1');
      g.addColorStop(0.36, '#efe8dc');
      g.addColorStop(0.66, '#faf6ee');
      g.addColorStop(1, '#c5b7a3');
    } else {
      g.addColorStop(0, '#3a0610');
      g.addColorStop(0.38, '#7f1124');
      g.addColorStop(0.65, '#9d172d');
      g.addColorStop(1, '#2a040b');
    }
    gctx.fillStyle = g;
    gctx.fillRect(fx, 0, fw + 1, c.height);
  }
  return c;
}

let cachedCurtainDark: HTMLCanvasElement | null | undefined;
let cachedCurtainLight: HTMLCanvasElement | null | undefined;
function getCurtainSprite(isLight: boolean): HTMLCanvasElement | null {
  if (isLight) {
    if (cachedCurtainLight === undefined) {
      cachedCurtainLight = buildCurtainSprite(true);
    }
    return cachedCurtainLight;
  }
  if (cachedCurtainDark === undefined) {
    cachedCurtainDark = buildCurtainSprite(false);
  }
  return cachedCurtainDark;
}

function playOptionalSfx(variant: OpeningSplashVariant): void {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
    const now = ctx.currentTime;
    if (variant === 'curtain_couple' || variant === 'curtain_projector') {
      [130.81, 196.0, 261.63].forEach((f, i) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = i === 0 ? 'triangle' : 'sine';
        o.frequency.setValueAtTime(f, now);
        g.gain.setValueAtTime(0.001, now);
        g.gain.linearRampToValueAtTime(i === 0 ? 0.075 : 0.038, now + 0.72);
        g.gain.exponentialRampToValueAtTime(0.001, now + 2.2);
        o.connect(g).connect(ctx.destination);
        o.start(now);
        o.stop(now + 2.25);
      });
    } else if (variant === 'curtain_clapper') {
      const bufSize = Math.floor(ctx.sampleRate * 0.07);
      const buf = ctx.createBuffer(1, bufSize, ctx.sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < bufSize; i++) {
        data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (ctx.sampleRate * 0.012));
      }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const filt = ctx.createBiquadFilter();
      filt.type = 'bandpass';
      filt.frequency.value = 1450;
      filt.Q.value = 1.6;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.24, now + 1.05);
      src.connect(filt).connect(g).connect(ctx.destination);
      src.start(now + 1.05);

      const o = ctx.createOscillator();
      const g2 = ctx.createGain();
      o.type = 'sine';
      o.frequency.setValueAtTime(523.25, now + 1.12);
      g2.gain.setValueAtTime(0.001, now + 1.12);
      g2.gain.linearRampToValueAtTime(0.065, now + 1.18);
      g2.gain.exponentialRampToValueAtTime(0.001, now + 2.1);
      o.connect(g2).connect(ctx.destination);
      o.start(now + 1.12);
      o.stop(now + 2.15);
    } else if (variant === 'film_countdown') {
      [0.03, 0.78, 1.56].forEach((dt, i) => {
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = 'sine';
        o.frequency.setValueAtTime(i === 2 ? 1200 : 1000, now + dt);
        g.gain.setValueAtTime(0.001, now + dt);
        g.gain.linearRampToValueAtTime(0.08, now + dt + 0.01);
        g.gain.exponentialRampToValueAtTime(0.001, now + dt + 0.09);
        o.connect(g).connect(ctx.destination);
        o.start(now + dt);
        o.stop(now + dt + 0.11);
      });
    }
    window.setTimeout(() => {
      void ctx.close().catch(() => {});
    }, 2800);
  } catch {
    // WebView 静音策略阻止自动播放音频时静默忽略
  }
}

function drawCurtainBackdrop(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  beamFromBottom: boolean,
  anchorY: number,
  propScale: number,
  isLight: boolean
): { beamP: number; flicker: number } {
  const screenWake = easeOutCubic(clamp((t - 0.3) / 1.4));
  const bg = ctx.createRadialGradient(w * 0.5, h * 0.44, 10, w * 0.5, h * 0.44, Math.max(w, h) * 0.72);
  if (isLight) {
    bg.addColorStop(
      0,
      `rgb(${Math.round(248 + 7 * screenWake)}, ${Math.round(244 + 9 * screenWake)}, ${Math.round(235 + 14 * screenWake)})`
    );
    bg.addColorStop(0.62, '#f5efe4');
    bg.addColorStop(1, '#e8e0d2');
  } else {
    bg.addColorStop(
      0,
      `rgb(${Math.round(18 + 38 * screenWake)}, ${Math.round(22 + 34 * screenWake)}, ${Math.round(36 + 32 * screenWake)})`
    );
    bg.addColorStop(0.65, '#0c111d');
    bg.addColorStop(1, '#04060b');
  }
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  const beamP = easeOutCubic(clamp((t - 0.22) / 1.05));
  const flicker = 0.94 + Math.sin(t * 42) * 0.04 + Math.sin(t * 17) * 0.02;

  if (beamP > 0) {
    if (beamFromBottom) {
      const ox = w * 0.5;
      const oy = anchorY - 44 * propScale;
      const bGrad = ctx.createLinearGradient(ox, oy, ox, 0);
      if (isLight) {
        bGrad.addColorStop(0, `rgba(235, 162, 46, ${0.36 * beamP * flicker})`);
        bGrad.addColorStop(0.55, `rgba(245, 184, 72, ${0.15 * beamP * flicker})`);
        bGrad.addColorStop(1, 'rgba(245, 184, 72, 0)');
      } else {
        bGrad.addColorStop(0, `rgba(255, 244, 210, ${0.62 * beamP * flicker})`);
        bGrad.addColorStop(0.55, `rgba(251, 191, 36, ${0.22 * beamP * flicker})`);
        bGrad.addColorStop(1, 'rgba(251, 191, 36, 0.03)');
      }
      ctx.fillStyle = bGrad;
      ctx.beginPath();
      ctx.moveTo(ox - 10 * propScale, oy);
      ctx.lineTo(ox + 10 * propScale, oy);
      ctx.lineTo(w * (0.5 + 0.45 * beamP), -8);
      ctx.lineTo(w * (0.5 - 0.45 * beamP), -8);
      ctx.closePath();
      ctx.fill();
    } else {
      const bGrad = ctx.createLinearGradient(w * 0.5, -10, w * 0.5, anchorY);
      if (isLight) {
        bGrad.addColorStop(0, `rgba(235, 162, 46, ${0.32 * beamP * flicker})`);
        bGrad.addColorStop(0.52, `rgba(245, 184, 72, ${0.14 * beamP * flicker})`);
        bGrad.addColorStop(1, 'rgba(245, 184, 72, 0)');
      } else {
        bGrad.addColorStop(0, `rgba(255, 244, 210, ${0.56 * beamP * flicker})`);
        bGrad.addColorStop(0.52, `rgba(251, 191, 36, ${0.22 * beamP * flicker})`);
        bGrad.addColorStop(1, 'rgba(251, 191, 36, 0.04)');
      }
      ctx.fillStyle = bGrad;
      ctx.beginPath();
      ctx.moveTo(w * 0.47, -10);
      ctx.lineTo(w * 0.53, -10);
      ctx.lineTo(w * (0.5 + 0.45 * beamP), h + 10);
      ctx.lineTo(w * (0.5 - 0.45 * beamP), h + 10);
      ctx.closePath();
      ctx.fill();

      const orbR = 40 * propScale * beamP;
      const orb = ctx.createRadialGradient(w * 0.5, 4, 1, w * 0.5, 4, orbR);
      if (isLight) {
        orb.addColorStop(0, `rgba(245, 166, 35, ${0.72 * beamP})`);
        orb.addColorStop(0.45, `rgba(251, 191, 36, ${0.26 * beamP})`);
        orb.addColorStop(1, 'rgba(251, 191, 36, 0)');
      } else {
        orb.addColorStop(0, `rgba(255, 252, 235, ${0.92 * beamP})`);
        orb.addColorStop(0.4, `rgba(253, 210, 110, ${0.38 * beamP})`);
        orb.addColorStop(1, 'rgba(253, 210, 110, 0)');
      }
      ctx.fillStyle = orb;
      ctx.fillRect(w * 0.5 - orbR, 0, orbR * 2, orbR + 12);
    }

    const rScale = Math.min(1.4, propScale);
    for (let i = 0; i < DUST_MOTES.length; i++) {
      const m = DUST_MOTES[i];
      const mx = ((m.x + m.vx * t + 1) % 1) * w;
      const my = ((m.y + m.vy * t + 1) % 1) * h;
      const coneR = beamFromBottom
        ? w * (0.06 + Math.max(0, 1 - my / Math.max(1, anchorY)) * 0.44)
        : w * (0.08 + (my / h) * 0.44);
      const dx = Math.abs(mx - w * 0.5) / Math.max(14, coneR);
      if (dx > 1) continue;
      const al = (1 - dx) * beamP * (0.35 + 0.55 * Math.abs(Math.sin(t * 2.6 + m.ph)));
      ctx.fillStyle = isLight ? `rgba(186, 114, 18, ${al * 0.72})` : `rgba(255, 243, 200, ${al})`;
      ctx.beginPath();
      ctx.arc(mx, my, m.r * rScale, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  return { beamP, flicker };
}

function drawCurtainSides(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  beamP: number,
  isLight: boolean
): void {
  const openP = easeInOutCubic(clamp((t - 0.1) / 1.5));
  const halfW = w * 0.52 * (1 - openP * 0.86);
  const sprite = getCurtainSprite(isLight);
  const rimAlpha = 0.42 * (0.3 + beamP * 0.7);

  for (let side = 0; side < 2; side++) {
    const isRight = side === 1;
    const startX = isRight ? w - halfW : 0;
    const edgeX = isRight ? startX : startX + halfW;

    if (isLight) {
      // 白天丝麻幕布内缘投影，增强层次感
      const shadowW = 10;
      const sGrad = ctx.createLinearGradient(
        isRight ? edgeX - shadowW : edgeX,
        0,
        isRight ? edgeX : edgeX + shadowW,
        0
      );
      sGrad.addColorStop(isRight ? 0 : 1, 'rgba(22, 34, 48, 0)');
      sGrad.addColorStop(isRight ? 1 : 0, 'rgba(22, 34, 48, 0.10)');
      ctx.fillStyle = sGrad;
      ctx.fillRect(isRight ? edgeX - shadowW : edgeX, 0, shadowW, h);
    }

    if (sprite) {
      ctx.drawImage(sprite, startX, 0, halfW + 1, h);
    } else {
      ctx.fillStyle = isLight ? '#e8dfd1' : '#7f1124';
      ctx.fillRect(startX, 0, halfW + 1, h);
    }

    ctx.fillStyle = isLight
      ? `rgba(196, 134, 34, ${0.42 + beamP * 0.34})`
      : `rgba(253, 224, 71, ${rimAlpha * 0.45})`;
    ctx.fillRect(edgeX - 2, 0, 4, h);
  }

  const topV = ctx.createLinearGradient(0, 0, 0, 32);
  if (isLight) {
    topV.addColorStop(0, 'rgba(110, 92, 68, 0.18)');
    topV.addColorStop(1, 'rgba(110, 92, 68, 0)');
  } else {
    topV.addColorStop(0, 'rgba(18, 2, 6, 0.88)');
    topV.addColorStop(1, 'rgba(18, 2, 6, 0)');
  }
  ctx.fillStyle = topV;
  ctx.fillRect(0, 0, w, 32);
}

/** A1：幕布拉开 + 暖心双人观影背影 & 爆米花桶 */
function renderCurtainCouple(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  isLight: boolean
): void {
  const isPortrait = h > w * 1.05;
  const propScale = Math.max(1.0, Math.min(w / 320, h / 220, 2.4));
  const anchorY = isPortrait ? h * 0.78 : h - 4;

  const { beamP } = drawCurtainBackdrop(ctx, w, h, t, false, anchorY, propScale, isLight);
  drawCurtainSides(ctx, w, h, t, beamP, isLight);

  ctx.fillStyle = isLight ? '#e2d9ca' : '#070912';
  ctx.fillRect(0, anchorY - 14 * propScale, w, h - (anchorY - 14 * propScale) + 4);

  const seatCount = isPortrait ? 5 : 9;
  const centerIdx = Math.floor(seatCount / 2);
  ctx.fillStyle = isLight ? '#d3c8b7' : '#0a0d17';
  for (let i = 0; i < seatCount; i++) {
    if (Math.abs(i - centerIdx) <= 1) continue;
    const sx = (i + 0.5) * (w / seatCount);
    const sw = 28 * propScale;
    const sh = 30 * propScale;
    roundedRectPath(ctx, sx - sw / 2, anchorY - sh, sw, sh + 8, [9 * propScale, 9 * propScale, 0, 0]);
    ctx.fill();
  }

  const rise = easeOutCubic(clamp((t - 0.35) / 0.75));
  const yBase = anchorY + (1 - rise) * 32 * propScale;
  const cx = w * 0.5;
  const lean = Math.sin(clamp((t - 1.1) / 1.1) * Math.PI) * 0.08;

  ctx.save();
  ctx.translate(cx, yBase);
  ctx.scale(propScale, propScale);

  if (beamP > 0.1) {
    const halo = ctx.createRadialGradient(0, -34, 8, 0, -34, 72);
    halo.addColorStop(0, isLight ? `rgba(245, 166, 35, ${0.24 * beamP})` : `rgba(253, 224, 130, ${0.3 * beamP})`);
    halo.addColorStop(1, 'rgba(253, 224, 130, 0)');
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(0, -34, 72, 0, Math.PI * 2);
    ctx.fill();
  }

  ctx.fillStyle = isLight ? '#2d3b4d' : '#121320';
  ctx.strokeStyle = isLight ? `rgba(217, 146, 40, ${0.42 * beamP + 0.16})` : `rgba(253, 210, 110, ${0.28 * beamP})`;
  ctx.lineWidth = 1.2;
  roundedRectPath(ctx, -62, -32, 124, 38, [12, 12, 0, 0]);
  ctx.fill();
  ctx.stroke();

  const figureFill = isLight ? '#1d2a3a' : '#090b13';
  const rimStroke = isLight ? `rgba(245, 174, 52, ${0.86 * beamP})` : `rgba(254, 232, 155, ${0.74 * beamP})`;

  // Left viewer
  ctx.save();
  ctx.translate(-26, -34);
  ctx.rotate(lean * 0.6);
  ctx.fillStyle = figureFill;
  ctx.beginPath();
  ctx.ellipse(0, 16, 22, 18, 0, Math.PI, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(0, -8, 15, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = rimStroke;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(0, -8, 15, -Math.PI * 0.85, -Math.PI * 0.15);
  ctx.stroke();
  ctx.restore();

  // Right viewer
  ctx.save();
  ctx.translate(25, -31);
  ctx.rotate(-lean);
  ctx.fillStyle = figureFill;
  ctx.beginPath();
  ctx.ellipse(0, 15, 19, 16, 0, Math.PI, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(4, -22, 5.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(0, -7, 13.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.strokeStyle = rimStroke;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(0, -7, 13.5, -Math.PI * 0.88, -Math.PI * 0.12);
  ctx.stroke();
  ctx.restore();

  // Striped popcorn bucket
  ctx.save();
  ctx.translate(0, -24);
  ctx.fillStyle = isLight ? '#fde68a' : '#fef3c7';
  ctx.strokeStyle = 'rgba(217, 119, 6, 0.52)';
  ctx.lineWidth = 0.85;
  [
    [-5, -13, 4.5],
    [0, -15, 5],
    [5, -13, 4.5],
    [-2, -10, 4],
    [3, -10, 4],
  ].forEach(([px, py, pr]) => {
    ctx.beginPath();
    ctx.arc(px, py, pr, 0, Math.PI * 2);
    ctx.fill();
    if (isLight) ctx.stroke();
  });
  ctx.beginPath();
  ctx.moveTo(-10, -10);
  ctx.lineTo(10, -10);
  ctx.lineTo(7.5, 12);
  ctx.lineTo(-7.5, 12);
  ctx.closePath();
  ctx.fillStyle = isLight ? '#ffffff' : '#fffbeb';
  ctx.fill();
  ctx.save();
  ctx.clip();
  ctx.fillStyle = '#e11d48';
  [-8, -1.5, 5].forEach((sx) => ctx.fillRect(sx, -11, 3.2, 24));
  ctx.restore();
  if (isLight) {
    ctx.strokeStyle = 'rgba(29, 42, 58, 0.22)';
    ctx.lineWidth = 0.9;
    ctx.stroke();
  }
  ctx.restore();

  ctx.restore();
}

/** A2：幕布拉开 + 经典场记板「啪」清脆合板 */
function renderCurtainClapper(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  isLight: boolean
): void {
  const isPortrait = h > w * 1.05;
  const propScale = Math.max(1.0, Math.min(w / 320, h / 220, 2.35));
  const anchorY = isPortrait ? h * 0.72 : h - 10;
  const centerY = anchorY - 46 * propScale;

  const { beamP } = drawCurtainBackdrop(ctx, w, h, t, false, anchorY, propScale, isLight);
  drawCurtainSides(ctx, w, h, t, beamP, isLight);

  const cx = w * 0.5;
  const enterP = easeOutBack(clamp((t - 0.35) / 0.52));

  let armAngle = -0.52;
  if (t >= 0.95) {
    const cp = clamp((t - 0.95) / 0.11);
    armAngle = -0.52 * (1 - cp * cp);
    if (t >= 1.06 && t < 1.24) {
      armAngle = -Math.sin(((t - 1.06) / 0.18) * Math.PI) * 0.06;
    } else if (t >= 1.24) {
      armAngle = 0;
    }
  }

  const shake =
    t >= 1.05 && t < 1.22
      ? Math.sin((t - 1.05) * 90) * 2.5 * propScale * (1 - (t - 1.05) / 0.17)
      : 0;

  if (t >= 1.05) {
    const bt = clamp((t - 1.05) / 0.85);
    const burstY = centerY - 18 * propScale;
    ctx.save();
    ctx.strokeStyle = isLight ? `rgba(217, 119, 6, ${(1 - bt) * 0.75})` : `rgba(253, 224, 71, ${(1 - bt) * 0.65})`;
    ctx.lineWidth = (2 * (1 - bt) + 0.5) * Math.min(1.4, propScale);
    ctx.beginPath();
    ctx.arc(cx, burstY, (18 + easeOutCubic(bt) * 70) * propScale, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = isLight ? `rgba(234, 138, 22, ${(1 - bt) * 0.95})` : `rgba(254, 240, 138, ${(1 - bt) * 0.95})`;
    for (let i = 0; i < SPARK_BURST.length; i++) {
      const s = SPARK_BURST[i];
      const d = easeOutCubic(bt) * s.spd * propScale;
      const sx = cx + Math.cos(s.a) * d;
      const sy = burstY + Math.sin(s.a) * d * 0.72;
      ctx.beginPath();
      ctx.arc(sx, sy, s.r * (1 - bt * 0.4) * Math.min(1.4, propScale), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  if (enterP > 0.01) {
    ctx.save();
    ctx.translate(cx, centerY + (1 - enterP) * 38 * propScale + shake);
    ctx.scale(enterP * propScale, enterP * propScale);

    const bw = 94;
    const bh = 58;
    const barH = 13;

    ctx.fillStyle = isLight ? 'rgba(22, 34, 48, 0.16)' : 'rgba(0,0,0,0.48)';
    ctx.beginPath();
    ctx.ellipse(0, bh / 2 + 8, 48, 7, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = isLight ? '#1e293b' : '#151924';
    ctx.strokeStyle = isLight ? 'rgba(22, 34, 48, 0.32)' : 'rgba(255,255,255,0.28)';
    ctx.lineWidth = 1.5;
    roundedRectPath(ctx, -bw / 2, -bh / 2 + barH, bw, bh - barH, [0, 0, 7, 7]);
    ctx.fill();
    ctx.stroke();

    ctx.strokeStyle = isLight ? 'rgba(255,255,255,0.24)' : 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(-bw / 2 + 8, -bh / 2 + barH + 14);
    ctx.lineTo(bw / 2 - 8, -bh / 2 + barH + 14);
    ctx.moveTo(-bw / 2 + 8, -bh / 2 + barH + 28);
    ctx.lineTo(bw / 2 - 8, -bh / 2 + barH + 28);
    ctx.moveTo(-14, -bh / 2 + barH + 14);
    ctx.lineTo(-14, -bh / 2 + barH + 28);
    ctx.moveTo(18, -bh / 2 + barH + 14);
    ctx.lineTo(18, -bh / 2 + barH + 28);
    ctx.stroke();

    const drawStripedBar = (x: number, y: number, wBar: number, hBar: number, invert: boolean) => {
      ctx.save();
      roundedRectPath(ctx, x, y, wBar, hBar, 2.5);
      ctx.fillStyle = isLight ? '#1e293b' : '#11141c';
      ctx.fill();
      ctx.clip();
      ctx.fillStyle = '#f8fafc';
      for (let i = -2; i < 8; i++) {
        ctx.beginPath();
        const sx = x + i * 18;
        const slant = invert ? -7 : 7;
        ctx.moveTo(sx, y);
        ctx.lineTo(sx + 9, y);
        ctx.lineTo(sx + 9 + slant, y + hBar);
        ctx.lineTo(sx + slant, y + hBar);
        ctx.closePath();
        ctx.fill();
      }
      ctx.restore();
      ctx.strokeStyle = isLight ? 'rgba(22, 34, 48, 0.34)' : 'rgba(255,255,255,0.25)';
      ctx.lineWidth = 1;
      ctx.strokeRect(x, y, wBar, hBar);
    };

    drawStripedBar(-bw / 2, -bh / 2, bw, barH, false);

    ctx.save();
    ctx.translate(-bw / 2 + 4, -bh / 2);
    ctx.rotate(armAngle);
    drawStripedBar(-4, -barH, bw, barH, true);
    ctx.fillStyle = isLight ? '#f59e0b' : '#fbbf24';
    ctx.beginPath();
    ctx.arc(2, -barH / 2, 2.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.restore();
  }
}

/** A3：幕布拉开 + 经典双轮 35mm 放映机剪影 */
function renderCurtainProjector(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  isLight: boolean
): void {
  const isPortrait = h > w * 1.05;
  const propScale = Math.max(1.0, Math.min(w / 320, h / 220, 2.35));
  const anchorY = isPortrait ? h * 0.78 : h - 6;

  const { beamP } = drawCurtainBackdrop(ctx, w, h, t, true, anchorY, propScale, isLight);
  drawCurtainSides(ctx, w, h, t, beamP, isLight);

  const cx = w * 0.5;
  const rise = easeOutCubic(clamp((t - 0.18) / 0.65));
  const yBase = anchorY + (1 - rise) * 28 * propScale;

  ctx.save();
  ctx.translate(cx, yBase);
  ctx.scale(propScale, propScale);

  const drawReel = (rx: number, ry: number, rad: number, speed: number) => {
    ctx.save();
    ctx.translate(rx, ry);
    ctx.rotate(t * speed);
    ctx.fillStyle = isLight ? '#1e293b' : '#141824';
    ctx.strokeStyle = isLight
      ? `rgba(202, 138, 4, ${0.72 + 0.25 * beamP})`
      : `rgba(253, 210, 110, ${0.55 + 0.3 * beamP})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, 0, rad, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = isLight
      ? 'rgba(250, 245, 235, 0.85)'
      : `rgba(253, 224, 130, ${0.26 + 0.25 * beamP})`;
    for (let i = 0; i < 4; i++) {
      const a = (i * Math.PI) / 2;
      ctx.beginPath();
      ctx.arc(Math.cos(a) * rad * 0.54, Math.sin(a) * rad * 0.54, rad * 0.22, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = isLight ? '#d97706' : '#fbbf24';
    ctx.beginPath();
    ctx.arc(0, 0, 3.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  };

  drawReel(-22, -46, 17, 3.6);
  drawReel(22, -44, 15, 4.2);

  ctx.fillStyle = isLight ? '#1b2636' : '#0f131f';
  ctx.strokeStyle = isLight
    ? `rgba(202, 138, 4, ${0.52 * beamP + 0.28})`
    : `rgba(253, 210, 110, ${0.42 * beamP + 0.18})`;
  ctx.lineWidth = 1.4;
  roundedRectPath(ctx, -24, -34, 48, 28, 6);
  ctx.fill();
  ctx.stroke();

  ctx.fillStyle = isLight ? '#243247' : '#161b2a';
  ctx.beginPath();
  ctx.moveTo(-8, -34);
  ctx.lineTo(8, -34);
  ctx.lineTo(12, -44);
  ctx.lineTo(-12, -44);
  ctx.closePath();
  ctx.fill();
  ctx.stroke();

  const lg = ctx.createRadialGradient(0, -44, 1, 0, -44, 20);
  if (isLight) {
    lg.addColorStop(0, `rgba(245, 158, 11, ${0.88 * beamP})`);
    lg.addColorStop(0.5, `rgba(251, 191, 36, ${0.35 * beamP})`);
    lg.addColorStop(1, 'rgba(251, 191, 36, 0)');
  } else {
    lg.addColorStop(0, `rgba(255, 253, 235, ${0.96 * beamP})`);
    lg.addColorStop(0.5, `rgba(251, 191, 36, ${0.5 * beamP})`);
    lg.addColorStop(1, 'rgba(251, 191, 36, 0)');
  }
  ctx.fillStyle = lg;
  ctx.beginPath();
  ctx.arc(0, -44, 20, 0, Math.PI * 2);
  ctx.fill();

  ctx.strokeStyle = isLight ? 'rgba(30, 41, 59, 0.58)' : 'rgba(253, 210, 110, 0.35)';
  ctx.lineWidth = 2.4;
  ctx.beginPath();
  ctx.moveTo(-10, -6);
  ctx.lineTo(-22, 14);
  ctx.moveTo(10, -6);
  ctx.lineTo(22, 14);
  ctx.moveTo(0, -6);
  ctx.lineTo(0, 14);
  ctx.stroke();

  ctx.restore();
}

/**
 * D：35mm 复古电影胶片片头 · 3 → 2 → 1 精准倒数（支持深夜暗房 & 白天日光胶片双主题）
 * （零 shadowBlur、零 screen 混合模式 GPU 回读，在手机与老投影仪上全程锁死 60fps）
 */
function renderFilmCountdown(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  t: number,
  isLight: boolean
): void {
  const stepDur = 0.78;
  const beatIdx = Math.min(2, Math.floor(t / stepDur));
  const digit = 3 - beatIdx;
  const beatT = clamp((t - beatIdx * stepDur) / stepDur);
  const inEndBloom = t >= stepDur * 3;
  const endP = clamp((t - stepDur * 3) / 0.28);

  const flicker = 0.93 + Math.sin(t * 54) * 0.04 + Math.cos(t * 31) * 0.03;
  const jitterX = Math.sin(t * 97) * 0.8;
  const jitterY = Math.cos(t * 83) * 0.7;

  const bg = ctx.createRadialGradient(w * 0.5, h * 0.5, 10, w * 0.5, h * 0.5, Math.max(w, h) * 0.68);
  if (isLight) {
    const lf = 0.985 + (flicker - 0.93) * 0.2;
    bg.addColorStop(
      0,
      `rgb(${Math.min(255, Math.round(252 * lf))}, ${Math.min(255, Math.round(248 * lf))}, ${Math.min(255, Math.round(240 * lf))})`
    );
    bg.addColorStop(1, '#e6ddd0');
  } else {
    bg.addColorStop(
      0,
      `rgba(${Math.round(58 * flicker)}, ${Math.round(49 * flicker)}, ${Math.round(38 * flicker)}, 1)`
    );
    bg.addColorStop(1, '#0c0b0a');
  }
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, w, h);

  // Responsive 35mm film sprocket strips
  const stripW = Math.round(Math.max(24, Math.min(54, w * 0.068)));
  const holeW = Math.round(stripW * 0.5);
  const holeH = Math.round(holeW * 1.12);
  const pitch = Math.round(holeH * 1.85);
  const offset = (t * pitch * 4.5) % pitch;

  ctx.fillStyle = isLight ? '#ddd4c5' : '#070606';
  ctx.fillRect(0, 0, stripW, h);
  ctx.fillRect(w - stripW, 0, stripW, h);

  ctx.fillStyle = isLight ? '#faf7f1' : 'rgba(245, 226, 188, 0.26)';
  ctx.strokeStyle = 'rgba(184, 172, 153, 0.55)';
  ctx.lineWidth = 0.8;
  const leftHoleX = (stripW - holeW) / 2;
  const rightHoleX = w - stripW + (stripW - holeW) / 2;
  for (let y = -pitch; y < h + pitch; y += pitch) {
    roundedRectPath(ctx, leftHoleX, y + offset, holeW, holeH, 3);
    ctx.fill();
    if (isLight) ctx.stroke();
    roundedRectPath(ctx, rightHoleX, y + offset, holeW, holeH, 3);
    ctx.fill();
    if (isLight) ctx.stroke();
  }

  ctx.strokeStyle = isLight ? 'rgba(22, 34, 48, 0.16)' : 'rgba(255, 236, 200, 0.16)';
  ctx.lineWidth = 1;
  ctx.strokeRect(stripW + 6, 12, w - (stripW + 6) * 2, h - 24);

  const cx = w * 0.5 + jitterX;
  const cy = h * 0.5 + jitterY;
  const rad = Math.max(58, Math.min(w - stripW * 2 - 48, h - 96) * 0.36);

  ctx.strokeStyle = isLight ? 'rgba(22, 34, 48, 0.18)' : 'rgba(253, 230, 185, 0.24)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(stripW + 10, cy);
  ctx.lineTo(w - stripW - 10, cy);
  ctx.moveTo(cx, 16);
  ctx.lineTo(cx, h - 16);
  ctx.stroke();

  ctx.strokeStyle = isLight ? 'rgba(22, 34, 48, 0.52)' : 'rgba(253, 230, 185, 0.56)';
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  ctx.arc(cx, cy, rad, 0, Math.PI * 2);
  ctx.stroke();
  ctx.strokeStyle = isLight ? 'rgba(22, 34, 48, 0.26)' : 'rgba(253, 230, 185, 0.30)';
  ctx.lineWidth = 1.4;
  ctx.beginPath();
  ctx.arc(cx, cy, rad * 0.78, 0, Math.PI * 2);
  ctx.stroke();

  if (!inEndBloom) {
    const sweepAngle = -Math.PI / 2 + beatT * Math.PI * 2;
    ctx.fillStyle = isLight ? 'rgba(217, 138, 28, 0.18)' : 'rgba(251, 191, 36, 0.17)';
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.arc(cx, cy, rad, -Math.PI / 2, sweepAngle);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = isLight ? 'rgba(22, 34, 48, 0.78)' : 'rgba(254, 240, 195, 0.88)';
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(cx, cy);
    ctx.lineTo(cx + Math.cos(sweepAngle) * rad, cy + Math.sin(sweepAngle) * rad);
    ctx.stroke();

    // Soft radial aura behind numeral (replaces slow Skia software shadowBlur!)
    const aura = ctx.createRadialGradient(cx, cy, 4, cx, cy, rad * 0.75);
    aura.addColorStop(0, isLight ? 'rgba(245, 178, 56, 0.24)' : 'rgba(251, 191, 36, 0.28)');
    aura.addColorStop(1, 'rgba(251, 191, 36, 0)');
    ctx.fillStyle = aura;
    ctx.beginPath();
    ctx.arc(cx, cy, rad * 0.75, 0, Math.PI * 2);
    ctx.fill();

    const pop =
      beatT < 0.14 ? 0.86 + 0.18 * easeOutCubic(beatT / 0.14) : 1.0 + (1 - beatT) * 0.04;
    const fontPx = Math.round(rad * 1.02);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(pop, pop);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `900 ${fontPx}px "SF Pro Display", "Helvetica Neue", Arial, sans-serif`;
    ctx.fillStyle = isLight ? '#162230' : '#fef3c7';
    ctx.fillText(String(digit), 0, Math.round(fontPx * 0.04));
    ctx.restore();

    if (beatT < 0.11) {
      const fl = 1 - beatT / 0.11;
      ctx.fillStyle = isLight ? `rgba(255, 255, 255, ${fl * 0.45})` : `rgba(255, 244, 214, ${fl * 0.22})`;
      ctx.fillRect(stripW + 6, 12, w - (stripW + 6) * 2, h - 24);
    }
  }

  const scratchSeed = Math.floor(t * 22);
  ctx.strokeStyle = isLight ? 'rgba(92, 74, 52, 0.13)' : 'rgba(255, 244, 214, 0.14)';
  ctx.lineWidth = 0.9;
  for (let i = 0; i < 3; i++) {
    const sx =
      stripW +
      20 +
      (((scratchSeed * 43 + i * 97) % 100) / 100) * Math.max(20, w - stripW * 2 - 40);
    ctx.beginPath();
    ctx.moveTo(sx, 0);
    ctx.lineTo(sx + 1, h);
    ctx.stroke();
  }

  // Standard alpha-blended warm analog light leak (zero GPU framebuffer readback)
  const leakP = Math.sin(clamp(t / 2.62) * Math.PI);
  const lx = w * (0.9 - t * 0.16);
  const ly = h * 0.3;
  const lg1 = ctx.createRadialGradient(lx, ly, 8, lx, ly, Math.max(w, h) * 0.48);
  if (isLight) {
    lg1.addColorStop(0, `rgba(245, 158, 11, ${0.26 * leakP})`);
    lg1.addColorStop(0.5, `rgba(225, 29, 72, ${0.09 * leakP})`);
    lg1.addColorStop(1, 'rgba(225, 29, 72, 0)');
  } else {
    lg1.addColorStop(0, `rgba(251, 146, 60, ${0.42 * leakP})`);
    lg1.addColorStop(0.5, `rgba(225, 29, 72, ${0.18 * leakP})`);
    lg1.addColorStop(1, 'rgba(225, 29, 72, 0)');
  }
  ctx.fillStyle = lg1;
  ctx.fillRect(0, 0, w, h);

  if (inEndBloom) {
    const fg = ctx.createRadialGradient(cx, cy, 4, cx, cy, Math.max(w, h) * 0.72 * endP);
    if (isLight) {
      fg.addColorStop(0, `rgba(250, 247, 240, ${0.92 * endP})`);
      fg.addColorStop(0.6, `rgba(245, 196, 108, ${0.22 * endP})`);
      fg.addColorStop(1, 'rgba(245, 196, 108, 0)');
    } else {
      fg.addColorStop(0, `rgba(255, 248, 220, ${0.85 * endP})`);
      fg.addColorStop(0.6, `rgba(251, 191, 36, ${0.35 * endP})`);
      fg.addColorStop(1, 'rgba(251, 191, 36, 0)');
    }
    ctx.fillStyle = fg;
    ctx.fillRect(0, 0, w, h);
  }
}

const VARIANT_DURATION: Record<OpeningSplashVariant, number> = {
  curtain_couple: 2.4,
  curtain_clapper: 2.4,
  curtain_projector: 2.4,
  film_countdown: 2.62,
};

interface OpeningCinemaSplashProps {
  variant: OpeningSplashVariant;
  theme?: 'light' | 'dark';
  soundEnabled?: boolean;
  /** 片头即将淡出前先通知外壳挂载主页，确保片头播放全程 100% 独占主线程零卡顿 */
  onRevealApp?: () => void;
  onFinish: () => void;
}

export const OpeningCinemaSplash: React.FC<OpeningCinemaSplashProps> = ({
  variant,
  theme = 'dark',
  soundEnabled = false,
  onRevealApp,
  onFinish,
}) => {
  const isLight = theme === 'light';
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [fading, setFading] = useState(false);
  const doneRef = useRef(false);
  const isLightRef = useRef(isLight);
  const onRevealRef = useRef(onRevealApp);
  const onFinishRef = useRef(onFinish);
  isLightRef.current = isLight;
  onRevealRef.current = onRevealApp;
  onFinishRef.current = onFinish;

  const triggerExit = useCallback((fast = false) => {
    if (doneRef.current) return;
    doneRef.current = true;
    onRevealRef.current?.();
    // 给底层页面留 90ms 首帧挂载，随后用纯 GPU opacity 平滑淡出
    window.setTimeout(
      () => {
        setFading(true);
        window.setTimeout(() => {
          onFinishRef.current();
        }, fast ? 200 : 320);
      },
      fast ? 20 : 90
    );
  }, []);

  // 接管遥控器返回键与键盘任意跳过键，防止片头期间按返回误退 App
  useEffect(() => {
    const win = window as unknown as { __jycSplashBack?: () => boolean };
    win.__jycSplashBack = () => {
      triggerExit(true);
      return true;
    };
    const onKey = (e: KeyboardEvent) => {
      if (
        e.key === 'Escape' ||
        e.key === 'Enter' ||
        e.key === ' ' ||
        e.key === 'Backspace' ||
        e.keyCode === 13 ||
        e.keyCode === 23 ||
        e.keyCode === 4
      ) {
        e.preventDefault();
        e.stopPropagation();
        triggerExit(true);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      delete win.__jycSplashBack;
      window.removeEventListener('keydown', onKey, true);
    };
  }, [triggerExit]);

  // 可选微音效
  useEffect(() => {
    if (!soundEnabled) return;
    playOptionalSfx(variant);
  }, [soundEnabled, variant]);

  // 60fps 顺滑动画循环：2 帧冷启动预热 + 钳制 dt 防跳帧 + 1.5x DPR 上限降 GPU 负载
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const ctx = cv.getContext('2d', { alpha: false });
    if (!ctx) {
      triggerExit(true);
      return;
    }

    const dur = VARIANT_DURATION[variant] || 2.4;
    let rafId = 0;
    let warmupFrames = 2;
    let lastTs = 0;
    let elapsed = 0;
    let logicalW = 1;
    let logicalH = 1;
    let curDpr = 1;

    const resize = () => {
      curDpr = Math.min(window.devicePixelRatio || 1, 1.5);
      logicalW = Math.max(1, window.innerWidth);
      logicalH = Math.max(1, window.innerHeight);
      const tw = Math.round(logicalW * curDpr);
      const th = Math.round(logicalH * curDpr);
      if (cv.width !== tw || cv.height !== th) {
        cv.width = tw;
        cv.height = th;
      }
    };
    resize();
    window.addEventListener('resize', resize);

    const draw = (now: number) => {
      if (warmupFrames > 0) {
        // 前 2 帧先稳住首帧画面，待 WebView 首屏布局稳定后再推进时间，杜绝冷启动首秒跳帧卡顿
        warmupFrames--;
        lastTs = now;
      } else {
        const rawDt = Math.max(0, (now - lastTs) / 1000);
        lastTs = now;
        // 钳制单帧最大步进 34ms，就算偶遇 GC/后台同步也绝不会瞬间跳帧闪卡
        elapsed += Math.min(0.034, rawDt);
      }

      ctx.setTransform(curDpr, 0, 0, curDpr, 0, 0);
      const playT = Math.min(elapsed, dur);
      const lightNow = isLightRef.current;
      if (variant === 'curtain_couple') {
        renderCurtainCouple(ctx, logicalW, logicalH, playT, lightNow);
      } else if (variant === 'curtain_clapper') {
        renderCurtainClapper(ctx, logicalW, logicalH, playT, lightNow);
      } else if (variant === 'curtain_projector') {
        renderCurtainProjector(ctx, logicalW, logicalH, playT, lightNow);
      } else {
        renderFilmCountdown(ctx, logicalW, logicalH, playT, lightNow);
      }

      if (elapsed >= dur) {
        triggerExit(false);
        return;
      }
      rafId = window.requestAnimationFrame(draw);
    };

    rafId = window.requestAnimationFrame(draw);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, [triggerExit, variant]);

  return (
    <div
      data-force-dark={isLight ? undefined : 'true'}
      onClick={() => triggerExit(true)}
      className={`fixed inset-0 z-[120] select-none cursor-pointer transition-opacity duration-300 ${
        isLight ? 'bg-[#F5F2EC]' : 'bg-[#04060b]'
      } ${fading ? 'opacity-0 pointer-events-none' : 'opacity-100'}`}
    >
      <canvas ref={canvasRef} className="block w-full h-full" />
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          triggerExit(true);
        }}
        className={`absolute right-5 bottom-6 safe-bottom rounded-full px-3 py-1 text-[11px] font-bold cursor-pointer border ${
          isLight
            ? 'border-[#162230]/15 bg-white/80 text-[#162230]/75 hover:text-[#162230] shadow-xs'
            : 'border-white/20 bg-black/50 text-white/70 hover:text-white'
        }`}
      >
        跳过
      </button>
    </div>
  );
};
