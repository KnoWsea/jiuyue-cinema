import React, { useEffect, useState } from 'react';
import { Check, ChevronLeft, ChevronRight, Folder, Loader2, X } from 'lucide-react';
import { ROOT_FOLDER_ID, listFolder } from '../engine/cloud189';
import { useModalBackHandler } from '../engine/backHandlerStack';
import type { CloudFolder, LibraryRoot } from '../types';

interface FolderPickerModalProps {
  open: boolean;
  existingIds: Set<string>;
  onSelect: (root: LibraryRoot) => Promise<void>;
  onClose: () => void;
}

interface Crumb {
  id: string;
  name: string;
}

export const FolderPickerModal: React.FC<FolderPickerModalProps> = ({
  open,
  existingIds,
  onSelect,
  onClose,
}) => {
  const [trail, setTrail] = useState<Crumb[]>([{ id: ROOT_FOLDER_ID, name: '天翼云盘' }]);
  const [folders, setFolders] = useState<CloudFolder[]>([]);
  const [videoCount, setVideoCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const current = trail[trail.length - 1];

  useModalBackHandler(open, () => {
    if (trail.length > 1) {
      setTrail((prev) => prev.slice(0, -1));
    } else {
      onClose();
    }
    return true;
  });

  useEffect(() => {
    if (!open) return;
    let alive = true;
    setLoading(true);
    setError('');
    listFolder(current.id)
      .then((res) => {
        if (!alive) return;
        setFolders(res.folders);
        const vids = res.files.filter((f) => /\.(mp4|m4v|mkv|mov|ts|webm|avi)$/i.test(f.name)).length;
        setVideoCount(vids);
      })
      .catch((err) => {
        if (!alive) return;
        setError(err instanceof Error ? err.message : '读取目录失败');
      })
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [open, current.id]);

  if (!open) return null;

  const fullPath =
    trail.length <= 1
      ? '/'
      : '/' +
        trail
          .slice(1)
          .map((c) => c.name)
          .join('/');

  const canSelectCurrent = trail.length > 1 && !existingIds.has(current.id);

  const handleConfirm = async () => {
    if (!canSelectCurrent || submitting) return;
    setSubmitting(true);
    try {
      await onSelect({ id: current.id, name: current.name, path: fullPath });
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-tv-modal="true"
      className="fixed inset-0 z-50 flex items-end md:items-center justify-center bg-black/60 backdrop-blur-xs p-0 md:p-6"
      role="dialog"
      aria-label="选择天翼云盘根目录"
    >
      <div
        className="cinema-modal-surface w-full max-w-lg max-h-[85vh] flex flex-col rounded-t-[28px] md:rounded-[28px] border border-white/20 text-white shadow-2xl overflow-hidden animate-pop-up backdrop-blur-xl"
      >
        <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-3.5 border-b border-white/15 bg-white/6">
          <div className="flex items-center gap-2 min-w-0">
            {trail.length > 1 && (
              <button
                type="button"
                data-tv-focusable="true"
                onClick={() => setTrail((prev) => prev.slice(0, -1))}
                className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/12 text-white shrink-0 cursor-pointer"
                aria-label="返回上一级"
              >
                <ChevronLeft className="h-5 w-5" />
              </button>
            )}
            <div className="min-w-0">
              <div className="text-sm font-extrabold text-white truncate">选择影视根目录</div>
              <div className="text-[11px] font-bold text-white/70 truncate">{fullPath}</div>
            </div>
          </div>
          <button
            type="button"
            data-tv-focusable="true"
            onClick={onClose}
            className="flex h-9 w-9 items-center justify-center rounded-full text-white/75 hover:bg-white/15 cursor-pointer"
            aria-label="关闭"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-3 space-y-2">
          {loading ? (
            <div className="py-12 flex flex-col items-center gap-2 text-xs font-bold text-white/75">
              <Loader2 className="h-6 w-6 animate-spin text-white" />
              正在读取天翼云盘目录…
            </div>
          ) : error ? (
            <div className="rounded-2xl bg-white/12 border border-white/30 p-4 text-xs font-bold text-white">
              {error}
            </div>
          ) : folders.length === 0 ? (
            <div className="py-10 text-center text-xs font-bold text-white/70">
              此目录没有子文件夹{videoCount > 0 ? `（含 ${videoCount} 个视频，可直接设为根目录）` : ''}
            </div>
          ) : (
            folders.map((f) => {
              const added = existingIds.has(f.id);
              return (
                <button
                  key={f.id}
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => setTrail((prev) => [...prev, { id: f.id, name: f.name }])}
                  className="w-full flex items-center justify-between gap-3 rounded-2xl border border-white/15 bg-white/8 px-3.5 py-3 text-left hover:border-white/40 transition-all cursor-pointer"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-white/12 text-white shrink-0">
                      <Folder className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-sm font-extrabold text-white truncate">{f.name}</div>
                      {added && <div className="text-[11px] font-bold text-[#8CE6B4]">已在片库中</div>}
                    </div>
                  </div>
                  <ChevronRight className="h-4 w-4 text-white/60 shrink-0" />
                </button>
              );
            })
          )}
        </div>

        <div className="shrink-0 px-4 py-3 bg-white/6 border-t border-white/15 flex items-center justify-between gap-3 safe-bottom">
          <div className="text-[11px] font-bold text-white/75 min-w-0">
            {trail.length <= 1 ? (
              '点文件夹进入，选到节目目录后点右侧添加'
            ) : (
              <span className="truncate block">
                节目名将显示为 <strong className="text-white">{current.name}</strong>
                {videoCount > 0 ? `（含 ${videoCount} 个视频）` : ''}
              </span>
            )}
          </div>
          <button
            type="button"
            data-tv-focusable="true"
            disabled={!canSelectCurrent || submitting}
            onClick={() => void handleConfirm()}
            className="bistro-btn-primary shrink-0 inline-flex items-center gap-1.5 px-4 py-2.5 text-xs font-extrabold"
          >
            {submitting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Check className="h-4 w-4" />}
            {existingIds.has(current.id) ? '已添加' : '设为此根目录'}
          </button>
        </div>
      </div>
    </div>
  );
};
