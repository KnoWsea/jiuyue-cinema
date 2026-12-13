import React, { useEffect, useState } from 'react';
import { getFileUrl, isNativeCloud } from '../engine/cloud189';

interface CloudImageProps {
  fileId?: string;
  directUrl?: string;
  fallbackUrl?: string;
  alt: string;
  className?: string;
  placeholder?: React.ReactNode;
}

/**
 * 统一加载天翼云盘里的图片（封面 / 背景 / 演员头像）：
 * - 优先使用云盘里的同名封面或海报（fileId -> 解析直链缓存）
 * - 没有 fileId 时回退到 directUrl（如天翼云盘自动生成的视频截帧或 NFO 外链）
 * - 加载失败时再退回 fallbackUrl 或暖色占位
 */
export const CloudImage: React.FC<CloudImageProps> = ({
  fileId,
  directUrl,
  fallbackUrl,
  alt,
  className = '',
  placeholder,
}) => {
  const [src, setSrc] = useState<string | undefined>(() => (!fileId ? directUrl || fallbackUrl : undefined));
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    setFailed(false);
    if (fileId && isNativeCloud()) {
      getFileUrl(fileId)
        .then((u) => {
          if (alive) setSrc(u);
        })
        .catch(() => {
          if (alive) setSrc(directUrl || fallbackUrl);
        });
    } else {
      setSrc(directUrl || fallbackUrl);
    }
    return () => {
      alive = false;
    };
  }, [fileId, directUrl, fallbackUrl]);

  if (!src || failed) {
    return (
      <div className={`flex items-center justify-center bg-gradient-to-br from-[#FBE8D5] to-[#F3D5BD] text-[#9A7F6E] ${className}`}>
        {placeholder || <span className="text-xs font-extrabold px-2 text-center line-clamp-2">{alt}</span>}
      </div>
    );
  }

  return (
    <img
      src={src}
      alt={alt}
      loading="lazy"
      referrerPolicy="no-referrer"
      className={className}
      onError={() => {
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
