import React from 'react';
import { Film, FolderHeart, User } from 'lucide-react';
import { PetMascot } from './PetMascot';

export type CinemaTab = 'home' | 'library' | 'mine';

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
  dark = true,
}) => {
  const tabs: Array<{ key: CinemaTab; label: string; icon: React.ReactNode; dot?: boolean }> = [
    { key: 'home', label: '放映厅', icon: <Film className="h-5 w-5" strokeWidth={2.2} /> },
    { key: 'library', label: '目录', icon: <FolderHeart className="h-5 w-5" strokeWidth={2.2} /> },
    { key: 'mine', label: '我的', icon: <User className="h-5 w-5" strokeWidth={2.2} />, dot: hasUpdateDot },
  ];

  if (isTv) return null;

  return (
    <>
      {/* 手机端底部导航 */}
      <nav
        data-force-dark={dark ? 'true' : undefined}
        className={`md:hidden fixed inset-x-0 bottom-0 z-40 border-t backdrop-blur-md safe-bottom transition-colors ${
          dark
            ? 'border-white/15 text-white'
            : 'border-slate-900/10 text-[#162230] shadow-[0_-4px_20px_rgba(20,34,52,0.06)]'
        }`}
        style={{
          backgroundColor: dark ? 'rgba(20, 34, 48, 0.88)' : 'rgba(255, 255, 255, 0.92)',
        }}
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
                      ? 'text-[#141E2B] font-extrabold'
                      : 'text-[#64748B] font-bold'
                }`}
              >
                <div
                  className={`relative flex h-8 w-12 items-center justify-center rounded-2xl transition-colors ${
                    active
                      ? dark
                        ? 'bg-white/15'
                        : 'bg-[#141E2B]/10'
                      : ''
                  }`}
                >
                  {tab.icon}
                  {tab.dot && (
                    <span
                      className={`absolute right-2 top-1 h-2 w-2 rounded-full ring-2 ${
                        dark ? 'bg-white ring-[#142230]' : 'bg-rose-500 ring-white'
                      }`}
                    />
                  )}
                </div>
                <span className="text-[11px] leading-tight">{tab.label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* 平板 / 桌面端左侧导航栏 */}
      <aside
        data-tv-sidebar="true"
        data-force-dark={dark ? 'true' : undefined}
        className={`hidden md:flex fixed left-4 top-4 bottom-4 z-40 w-48 lg:w-56 flex-col justify-between rounded-[28px] border backdrop-blur-md p-4 transition-colors ${
          dark
            ? 'border-white/15 text-white shadow-[0_8px_28px_rgba(0,0,0,0.35)]'
            : 'border-slate-900/10 text-[#162230] shadow-[0_10px_28px_rgba(20,34,52,0.09)]'
        }`}
        style={{
          backgroundColor: dark ? 'rgba(16, 28, 40, 0.84)' : 'rgba(255, 255, 255, 0.92)',
        }}
        aria-label="侧边主导航"
      >
        <div className="space-y-5">
          <div className="flex items-center gap-2.5 px-1 pt-1">
            <PetMascot
              variant="duo"
              className={`h-11 w-11 rounded-2xl border ${dark ? 'border-white/20' : 'border-slate-900/10'}`}
            />
            <div className="min-w-0">
              <div className={`text-base font-extrabold truncate ${dark ? 'text-white' : 'text-[#141E2B]'}`}>
                四宝影院
              </div>
              <div className={`text-[11px] font-bold ${dark ? 'text-white/65' : 'text-[#64748B]'}`}>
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
                        ? 'bg-[#141E2B] text-white font-extrabold shadow-sm'
                        : 'text-[#526477] hover:bg-slate-900/6 font-bold'
                  }`}
                >
                  <div className="flex items-center gap-3">
                    {tab.icon}
                    <span>{tab.label}</span>
                  </div>
                  {tab.dot && (
                    <span className={`h-2.5 w-2.5 rounded-full ${dark ? 'bg-white' : active ? 'bg-amber-300' : 'bg-rose-500'}`} />
                  )}
                </button>
              );
            })}
          </div>
        </div>

        <div
          className={`rounded-2xl border p-3 text-[11px] font-bold leading-relaxed ${
            dark
              ? 'bg-white/8 border-white/12 text-white/75'
              : 'bg-slate-900/4 border-slate-900/8 text-[#5E7083]'
          }`}
        >
          {isTv ? '遥控器方向键移动，确认键打开，返回键回上一页。' : '天翼云盘直连原画，支持手机、投影仪与电脑共用。'}
        </div>
      </aside>
    </>
  );
};
