import React from 'react';
import { Film, FolderHeart, Settings } from 'lucide-react';
import { PetMascot } from './PetMascot';

export type CinemaTab = 'home' | 'library' | 'settings';

interface BottomNavProps {
  activeTab: CinemaTab;
  onChange: (tab: CinemaTab) => void;
  hasUpdateDot?: boolean;
  isTv?: boolean;
  dark?: boolean;
}

export const BottomNav: React.FC<BottomNavProps> = ({
  activeTab,
  onChange,
  hasUpdateDot = false,
  isTv = false,
  dark = false,
}) => {
  const tabs: Array<{ key: CinemaTab; label: string; icon: React.ReactNode; dot?: boolean }> = [
    { key: 'home', label: '片库', icon: <Film className="h-5 w-5" strokeWidth={2.2} /> },
    { key: 'library', label: '目录', icon: <FolderHeart className="h-5 w-5" strokeWidth={2.2} /> },
    { key: 'settings', label: '设置', icon: <Settings className="h-5 w-5" strokeWidth={2.2} />, dot: hasUpdateDot },
  ];

  return (
    <>
      {/* 手机端底部导航 */}
      {!isTv && (
        <nav
          className={`md:hidden fixed inset-x-0 bottom-0 z-40 border-t backdrop-blur-md safe-bottom transition-colors ${
            dark
              ? 'border-white/15 text-white'
              : 'border-[var(--border-soft)] bg-white/95'
          }`}
          style={dark ? { backgroundColor: 'rgba(20, 34, 48, 0.86)' } : undefined}
          aria-label="底部主导航"
        >
          <div className="mx-auto flex max-w-md items-center justify-around gap-1 px-2 pt-2 pb-1">
            {tabs.map((tab) => {
              const active = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => onChange(tab.key)}
                  className={`relative flex flex-1 flex-col items-center justify-center gap-0.5 rounded-2xl py-1.5 transition-all cursor-pointer ${
                    dark
                      ? active
                        ? 'text-white font-extrabold'
                        : 'text-white/65 font-bold'
                      : active
                        ? 'text-[var(--primary-dark)] font-extrabold'
                        : 'text-[#8C705F] font-bold'
                  }`}
                >
                  <div
                    className={`relative flex h-8 w-12 items-center justify-center rounded-2xl transition-colors ${
                      active
                        ? dark
                          ? 'bg-white/15'
                          : 'bg-[var(--primary-soft)]'
                        : ''
                    }`}
                  >
                    {tab.icon}
                    {tab.dot && (
                      <span className="absolute right-2 top-1 h-2 w-2 rounded-full bg-[#D9534F] ring-2 ring-white" />
                    )}
                  </div>
                  <span className="text-[11px] leading-tight">{tab.label}</span>
                </button>
              );
            })}
          </div>
        </nav>
      )}

      {/* 平板 & 投影仪 TV 左侧导航栏（支持遥控器方向键切换） */}
      <aside
        data-tv-sidebar="true"
        className={`${isTv ? 'flex' : 'hidden md:flex'} fixed left-4 top-4 bottom-4 z-40 w-48 lg:w-56 flex-col justify-between rounded-[28px] border backdrop-blur-md p-4 transition-colors ${
          dark
            ? 'border-white/15 text-white shadow-[0_8px_28px_rgba(0,0,0,0.35)]'
            : 'border-[var(--border-soft)] bg-white/95 shadow-[0_8px_24px_rgba(122,74,42,0.08)]'
        }`}
        style={dark ? { backgroundColor: 'rgba(16, 28, 40, 0.84)' } : undefined}
        aria-label="侧边主导航"
      >
        <div className="space-y-5">
          <div className="flex items-center gap-2.5 px-1 pt-1">
            <div
              className={`flex h-12 w-16 items-center justify-center rounded-2xl border p-1 shrink-0 ${
                dark ? 'bg-white/10 border-white/15' : 'bg-[#FFF9F1] border-[var(--border-soft)]'
              }`}
            >
              <PetMascot variant="duo" className="h-9 w-[52px]" />
            </div>
            <div className="min-w-0">
              <div className={`text-base font-extrabold truncate ${dark ? 'text-white' : 'text-[#3D261C]'}`}>
                四宝影院
              </div>
              <div className={`text-[11px] font-bold ${dark ? 'text-white/65' : 'text-[#9A7F6E]'}`}>
                家庭放映室
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            {tabs.map((tab) => {
              const active = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  data-tv-focusable="true"
                  onClick={() => onChange(tab.key)}
                  className={`w-full flex items-center justify-between gap-2.5 rounded-2xl px-3.5 py-3 text-sm transition-all cursor-pointer ${
                    dark
                      ? active
                        ? 'bg-white/18 text-white font-extrabold'
                        : 'text-white/75 hover:bg-white/10 font-bold'
                      : active
                        ? 'bg-[var(--primary-soft)] text-[var(--primary-dark)] font-extrabold'
                        : 'text-[#7D6354] hover:bg-[var(--bg-warm)] font-bold'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    {tab.icon}
                    <span>{tab.label}</span>
                  </div>
                  {tab.dot && <span className="h-2.5 w-2.5 rounded-full bg-[#D9534F]" />}
                </button>
              );
            })}
          </div>
        </div>

        <div
          className={`rounded-2xl border p-3 text-[11px] font-bold leading-relaxed ${
            dark
              ? 'bg-white/8 border-white/12 text-white/75'
              : 'bg-[#FFF9F1] border-[var(--border-soft)] text-[#8C705F]'
          }`}
        >
          {isTv ? '遥控器方向键移动，确认键打开，返回键回上一页。' : '天翼云盘直连原画，支持手机与投影仪共用。'}
        </div>
      </aside>
    </>
  );
};
