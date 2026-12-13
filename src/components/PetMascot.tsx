import React, { useEffect, useRef, useState } from 'react';

export type KitchenPetVariant = 'duo' | 'gaogao' | 'jiuyue' | 'celebrate' | 'loaf' | 'stretch';

interface PetPose {
  src: string;
  alt: string;
}

interface PetMascotProps {
  variant?: KitchenPetVariant;
  className?: string;
  alt?: string;
  /** 当传入的 seed 变化时自动重新随机切换一个新姿势 */
  seed?: string | number;
  /** 允许点击贴纸手动切换下一个姿势（默认开启） */
  interactive?: boolean;
}

const PET_POOLS: Record<KitchenPetVariant, PetPose[]> = {
  duo: [
    { src: './pets/kitchen-duo.webp', alt: '搞搞大厨与九月试吃官' },
    { src: './pets/kitchen-duo-2.webp', alt: '搞搞端热砂锅与九月蹲喂食器等饭' },
    { src: './pets/kitchen-duo-3.webp', alt: '搞搞举小锅铲与九月戳木勺' },
  ],
  gaogao: [
    { src: './pets/kitchen-gaogao.webp', alt: '搞搞小厨师' },
    { src: './pets/kitchen-gaogao-2.webp', alt: '搞搞端香喷喷热砂锅' },
    { src: './pets/kitchen-gaogao-3.webp', alt: '搞搞戴厨师帽挥小锅铲' },
  ],
  jiuyue: [
    { src: './pets/kitchen-jiuyue.webp', alt: '九月试吃官大爷坐' },
    { src: './pets/kitchen-jiuyue-2.webp', alt: '九月蹲自动喂食器盯空碗' },
    { src: './pets/kitchen-jiuyue-3.webp', alt: '九月红格领巾戳木勺试吃' },
    { src: './pets/jiuyue-closeup.webp', alt: '九月大圆眼近距离催饭' },
  ],
  celebrate: [
    { src: './pets/celebrate-duo.webp', alt: '搞搞和九月开心欢呼' },
    { src: './pets/celebrate-duo-2.webp', alt: '搞搞伸爪欢呼与九月按星星' },
    { src: './pets/celebrate-duo-3.webp', alt: '搞搞举彩旗与九月开心庆祝' },
  ],
  loaf: [
    { src: './pets/jiuyue-loaf.webp', alt: '九月揣手猫面包' },
    { src: './pets/jiuyue-liontail.webp', alt: '九月小狮尾回头凝视' },
    { src: './pets/jiuyue-closeup.webp', alt: '九月死亡怼脸大圆眼' },
  ],
  stretch: [
    { src: './pets/jiuyue-stretch.webp', alt: '九月伸大懒腰' },
    { src: './pets/jiuyue-sploot.webp', alt: '九月青蛙大劈叉摊猫饼' },
    { src: './pets/jiuyue-belly.webp', alt: '九月翻肚皮遮眼打盹' },
    { src: './pets/jiuyue-faceplant.webp', alt: '九月埋头睡成糯米糍' },
  ],
};

const DUO_VARIANTS = new Set<KitchenPetVariant>(['duo', 'celebrate']);
const lastPickedByVariant = new Map<string, number>();
const preloadedSrcs = new Set<string>();

function pickRandomIndex(poolKey: string, length: number, avoid?: number): number {
  if (length <= 1) return 0;
  const prev = avoid ?? lastPickedByVariant.get(poolKey);
  let idx = Math.floor(Math.random() * length);
  if (prev !== undefined && idx === prev) {
    idx = (idx + 1 + Math.floor(Math.random() * (length - 1))) % length;
  }
  lastPickedByVariant.set(poolKey, idx);
  return idx;
}

export const PetMascot: React.FC<PetMascotProps> = ({
  variant = 'duo',
  className = 'h-16',
  alt,
  seed,
  interactive = true,
}) => {
  const pool = PET_POOLS[variant];
  const isDuo = DUO_VARIANTS.has(variant);
  const [poseIdx, setPoseIdx] = useState<number>(() => pickRandomIndex(variant, pool.length));
  const lastKeyRef = useRef<string>(`${variant}|${seed ?? ''}`);

  useEffect(() => {
    const nextKey = `${variant}|${seed ?? ''}`;
    if (lastKeyRef.current !== nextKey) {
      lastKeyRef.current = nextKey;
      setPoseIdx((prev) => pickRandomIndex(variant, pool.length, prev));
    }
  }, [variant, seed, pool.length]);

  useEffect(() => {
    for (const p of pool) {
      if (!preloadedSrcs.has(p.src)) {
        preloadedSrcs.add(p.src);
        const img = new Image();
        img.src = p.src;
      }
    }
  }, [pool]);

  const entry = pool[poseIdx % pool.length] ?? pool[0];
  const canCycle = interactive && pool.length > 1;
  // 去掉外部可能误传的 w-auto，统一由固定宽高比或显式固定宽度锁死盒子尺寸，杜绝切换姿势时排版跳动
  const sanitizedClassName = className.replace(/\bw-auto\b/g, '').trim();
  const hasExplicitWidth = /\bw-(\[[^\]]+\]|\d+(\.\d+)?|full)\b/.test(sanitizedClassName);
  const aspectClass = hasExplicitWidth ? '' : isDuo ? 'aspect-[16/11]' : 'aspect-square';

  const handleClick = canCycle
    ? (e: React.MouseEvent<HTMLImageElement>) => {
        e.stopPropagation();
        setPoseIdx((prev) => {
          const next = (prev + 1) % pool.length;
          lastPickedByVariant.set(variant, next);
          return next;
        });
      }
    : undefined;

  return (
    <img
      src={entry.src}
      alt={alt ?? entry.alt}
      title={canCycle ? '点一下换个姿势～' : undefined}
      onClick={handleClick}
      draggable={false}
      width={isDuo ? 640 : 440}
      height={440}
      className={`shrink-0 select-none object-contain object-center drop-shadow-[0_3px_6px_rgba(61,38,28,0.12)] ${aspectClass} ${
        canCycle ? 'cursor-pointer transition-transform active:scale-95' : ''
      } ${sanitizedClassName}`}
    />
  );
};
