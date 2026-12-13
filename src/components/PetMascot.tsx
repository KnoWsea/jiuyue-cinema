import React from 'react';

export type KitchenPetVariant = 'duo' | 'gaogao' | 'jiuyue' | 'celebrate' | 'loaf' | 'stretch';

interface PetMascotProps {
  variant?: KitchenPetVariant;
  className?: string;
  alt?: string;
  seed?: string | number;
  interactive?: boolean;
}

/**
 * 统一展示「四宝影院」App 专属圆角图标（与桌面启动图标 100% 一致）
 */
export const PetMascot: React.FC<PetMascotProps> = ({
  className = 'h-12 w-12',
  alt = '四宝影院',
}) => {
  const sanitized = className.replace(/\bw-auto\b/g, '').trim();
  return (
    <img
      src="./icon-192.png"
      alt={alt}
      draggable={false}
      width={192}
      height={192}
      className={`shrink-0 select-none aspect-square rounded-2xl object-cover shadow-[0_4px_12px_rgba(0,0,0,0.32)] ${sanitized}`}
    />
  );
};
