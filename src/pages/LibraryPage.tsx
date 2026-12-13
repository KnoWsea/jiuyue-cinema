import React, { useMemo, useState } from 'react';
import { Folder, FolderPlus, Info, RefreshCw, Trash2 } from 'lucide-react';
import { FolderPickerModal } from '../components/FolderPickerModal';
import { useCinema } from '../store/useCinemaStore';

export const LibraryPage: React.FC = () => {
  const { isTv, authStatus, loginCloud, roots, shows, scanningIds, addRoot, removeRoot, scanRoot, navigate } = useCinema();
  const [pickerOpen, setPickerOpen] = useState(false);
  const existingIds = useMemo(() => new Set(roots.map((r) => r.id)), [roots]);

  return (
    <div className={`mx-auto ${isTv ? 'max-w-5xl px-8 pt-6 pb-12' : 'max-w-md md:max-w-3xl px-4 md:px-6 pt-4 md:pt-6 pb-28 md:pb-12'} space-y-4`}>
      <header className="bistro-card p-4 flex items-center justify-between gap-3">
        <div>
          <h1 className="text-base font-extrabold text-[#3D261C]">云盘根目录管理</h1>
          <div className="text-[11px] font-bold text-[#8C705F]">每个根目录对应一部剧集 / 综艺</div>
        </div>
        {authStatus === 'logged_in' ? (
          <button
            type="button"
            data-tv-focusable="true"
            onClick={() => setPickerOpen(true)}
            className="bistro-btn-primary inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-extrabold"
          >
            <FolderPlus className="h-4 w-4" />
            添加目录
          </button>
        ) : (
          <button
            type="button"
            data-tv-focusable="true"
            onClick={() => void loginCloud()}
            className="bistro-btn-primary px-3.5 py-2 text-xs font-extrabold"
          >
            先登录天翼云盘
          </button>
        )}
      </header>

      <section className="space-y-2.5">
        {roots.length === 0 ? (
          <div className="bistro-card p-6 text-center text-xs font-bold text-[#8C705F]">
            尚未指定根目录，点击右上角「添加目录」浏览天翼云盘选择。
          </div>
        ) : (
          roots.map((r) => {
            const show = shows[r.id];
            const scanning = Boolean(scanningIds[r.id]);
            return (
              <div key={r.id} className="bistro-card p-3.5 flex items-center justify-between gap-3">
                <button
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => navigate({ name: 'show', rootId: r.id })}
                  className="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer"
                >
                  <div className="flex h-11 w-11 items-center justify-center rounded-2xl bg-[#FFF5E4] text-[#E8922D] shrink-0">
                    <Folder className="h-5 w-5" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-extrabold text-[#3D261C] truncate">{r.name}</div>
                    <div className="text-[11px] font-bold text-[#8C705F] truncate">
                      {r.path} {show ? `· ${show.seasons.length} 季 / ${show.episodeCount} 集` : ''}
                    </div>
                  </div>
                </button>
                <div className="flex items-center gap-1.5 shrink-0">
                  <button
                    type="button"
                    data-tv-focusable="true"
                    disabled={scanning || authStatus !== 'logged_in'}
                    onClick={() => void scanRoot(r.id, false)}
                    className="bistro-btn-soft p-2.5 text-[#5D4336] disabled:opacity-50"
                    aria-label="重新扫描"
                  >
                    <RefreshCw className={`h-4 w-4 ${scanning ? 'animate-spin' : ''}`} />
                  </button>
                  <button
                    type="button"
                    data-tv-focusable="true"
                    onClick={() => removeRoot(r.id)}
                    className="bistro-btn-soft p-2.5 text-[#C43E3A]"
                    aria-label="移除目录"
                  >
                    <Trash2 className="h-4 w-4" />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </section>

      <section className="bistro-card p-4 space-y-2 text-xs font-bold text-[#6E5547] leading-relaxed">
        <div className="flex items-center gap-1.5 text-[#3D261C] font-extrabold">
          <Info className="h-4 w-4 text-[#E8922D]" />
          目录与刮削文件约定（兼容 Emby / Kodi）
        </div>
        <ul className="list-disc pl-5 space-y-1 text-[11px]">
          <li>
            <strong>根目录名</strong>即为展示的节目名（如 <code className="bg-[#FFF3E4] px-1 rounded">/我的备份/monitoring</code> 显示为 <strong>monitoring</strong>）。
          </li>
          <li>
            根目录下可放 <code className="bg-[#FFF3E4] px-1 rounded">tvshow.nfo</code>（简介、评分、演员）、<code className="bg-[#FFF3E4] px-1 rounded">poster.jpg</code>、<code className="bg-[#FFF3E4] px-1 rounded">fanart.jpg</code> 与 <code className="bg-[#FFF3E4] px-1 rounded">.actors/演员名.jpg</code>。
          </li>
          <li>
            子目录自动识别 <code className="bg-[#FFF3E4] px-1 rounded">第1季</code>、<code className="bg-[#FFF3E4] px-1 rounded">S01</code>、<code className="bg-[#FFF3E4] px-1 rounded">Season 1</code> 或年份（<code className="bg-[#FFF3E4] px-1 rounded">2022</code> / <code className="bg-[#FFF3E4] px-1 rounded">2023</code>）；未分季则直接显示在「全部」。
          </li>
          <li>
            单集按文件名日期自动排序并显示为 <strong>1、标题</strong>；同目录放置同名 <code className="bg-[#FFF3E4] px-1 rounded">.jpg</code> 即作单集封面，未放则自动用天翼云盘视频截帧。
          </li>
        </ul>
      </section>

      <FolderPickerModal
        open={pickerOpen}
        existingIds={existingIds}
        onSelect={addRoot}
        onClose={() => setPickerOpen(false)}
      />
    </div>
  );
};
