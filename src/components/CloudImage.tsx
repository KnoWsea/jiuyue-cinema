import React, { useEffect, useState } from 'react';
import { getFileUrl, isNativeCloud } from '../engine/cloud189';
import {
  getMemoryCachedCover,
  invalidateMemoryCover,
  resolveCachedCover,
} from '../engine/imageCache';

interface CloudImageProps {
  fileId?: string;
  directUrl?: string;
  fallbackUrl?: string;
  alt: string;
  className?: string;
  style?: React.CSSProperties;
  placeholder?: React.ReactNode;
}

/**
 * 统一加载天翼云盘里的图片（封面 / 背景 / 演员头像）：
 * - 优先命中内存 + Android 本地磁盘缓存（退出重进秒开，不再重复拉网盘接口）
 * - 未命中时拉取天翼云盘直链并自动落盘缓存
 * - 加载失败时自动刷新直链或回退到 fallbackUrl / 暖色占位
 */
export const CloudImage: React.FC<CloudImageProps> = ({
  fileId,
  directUrl,
  fallbackUrl,
  alt,
  className = '',
  style,
  placeholder,
}) => {
  const [src, setSrc] = useState<string | undefined>(() => {
    const mem = getMemoryCachedCover(fileId, directUrl);
    if (mem) return mem;
    return !fileId ? directUrl || fallbackUrl : undefined;
  });
  const [failed, setFailed] = useState(false);
  const [retriedRemote, setRetriedRemote] = useState(false);

  useEffect(() => {
    let alive = true;
    setFailed(false);
    setRetriedRemote(false);

    const mem = getMemoryCachedCover(fileId, directUrl);
    if (mem) {
      setSrc(mem);
      return () => {
        alive = false;
      };
    }

    void resolveCachedCover(fileId, directUrl, fallbackUrl).then((resolved) => {
      if (alive) setSrc(resolved);
    });

    return () => {
      alive = false;
    };
  }, [fileId, directUrl, fallbackUrl]);

  if (!src || failed) {
    return (
      <div
        className={`flex items-center justify-center bg-gradient-to-br from-[#2B3748] to-[#1D2736] text-white/70 ${className}`}
        style={style}
      >
        {placeholder || <span className="text-xs font-extrabold px-2 text-center line-clamp-2">{alt}</span>}
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      className={className}
      style={style}
      onError={() => {
        if (!retriedRemote && fileId && isNativeCloud()) {
          setRetriedRemote(true);
          invalidateMemoryCover(fileId, directUrl);
          void getFileUrl(fileId, true)
            .then((fresh) => setSrc(fresh))
            .catch(() => {
              if (fallbackUrl) setSrc(fallbackUrl);
              else if (directUrl) setSrc(directUrl);
              else setFailed(true);
            });
          return;
        }
        if (src !== fallbackUrl && fallbackUrl) {
          setSrc(fallbackUrl);
        } else if (src !== directUrl && directUrl) {
          setSrc(directUrl);
        } else {
          setFailed(true);
        }
      }}
    />
  );
};
