import React, { useEffect, useState } from 'react';
import { AccountAuthModal } from './components/AccountAuthModal';
import { BottomNav, type CinemaTab } from './components/BottomNav';
import { CinemaUpdateBanner } from './components/CinemaUpdateBanner';
import {
  OpeningCinemaSplash,
  pickRandomSplashVariant,
  type OpeningSplashVariant,
} from './components/OpeningCinemaSplash';
import { AuthGatePage } from './pages/AuthGatePage';
import { HomePage } from './pages/HomePage';
import { LibraryPage } from './pages/LibraryPage';
import { PlayerPage } from './pages/PlayerPage';
import { SettingsPage } from './pages/SettingsPage';
import { ShowDetailPage } from './pages/ShowDetailPage';
import { StatsPage } from './pages/StatsPage';
import { CinemaProvider, useCinema } from './store/useCinemaStore';

const MainShell: React.FC = () => {
  const {
    isTv,
    resolvedTheme,
    prefs,
    route,
    switchTab,
    toastMessage,
    availableUpdate,
    syncConfig,
    accountSession,
    accountModalOpen,
    closeAccountModal,
  } = useCinema();

  // 冷启动随机播放 4 款无 Logo 电影片头之一（期间后台同步加载首页缓存，支持点屏/按键随时跳过）
  const [splashVariant, setSplashVariant] = useState<OpeningSplashVariant | null>(() => {
    if (prefs.openingSplashEnabled === false) return null;
    return pickRandomSplashVariant();
  });

  useEffect(() => {
    const onPreview = () => {
      setSplashVariant(pickRandomSplashVariant());
    };
    window.addEventListener('jyc-preview-splash', onPreview);
    return () => window.removeEventListener('jyc-preview-splash', onPreview);
  }, []);

  const splashOverlay = splashVariant ? (
    <OpeningCinemaSplash
      variant={splashVariant}
      soundEnabled={Boolean(prefs.openingSplashSound)}
      onFinish={() => setSplashVariant(null)}
    />
  ) : null;

  // 强制门禁：必须先通过家庭 Token 激活同步库并完成账号登录，无任何访客绕过入口
  const showAuthGate = !syncConfig || !accountSession;

  const isPlayer = route.name === 'player';
  const isShowDetail = route.name === 'show';
  const activeTab: CinemaTab =
    route.name === 'library'
      ? 'library'
      : route.name === 'mine' || route.name === 'settings'
        ? 'mine'
        : 'home';

  if (showAuthGate) {
    return (
      <div className="min-h-screen bg-cinema-paper relative">
        {splashOverlay}
        <CinemaUpdateBanner />
        {toastMessage && (
          <div data-force-dark="true" className="fixed inset-x-0 bottom-10 z-[80] flex justify-center px-4 pointer-events-none">
            <div className="rounded-2xl bg-[#182433]/92 px-4 py-2.5 text-xs font-bold text-[#FFF9F1] shadow-lg backdrop-blur-xs max-w-sm text-center">
              {toastMessage}
            </div>
          </div>
        )}
        <AuthGatePage />
      </div>
    );
  }

  return (
    <div
      className={`min-h-screen relative ${
        isShowDetail ? 'bg-[#101A26]' : 'bg-cinema-paper safe-top'
      }`}
    >
      {splashOverlay}
      {!isPlayer && <CinemaUpdateBanner />}
      <AccountAuthModal open={accountModalOpen} onClose={closeAccountModal} />

      {toastMessage && (
        <div data-force-dark="true" className="fixed inset-x-0 bottom-28 md:bottom-16 z-[60] flex justify-center px-4 pointer-events-none">
          <div className="rounded-2xl bg-[#182433]/92 px-4 py-2.5 text-xs font-bold text-[#FFF9F1] shadow-lg backdrop-blur-xs max-w-sm text-center">
            {toastMessage}
          </div>
        </div>
      )}

      <main className={isPlayer || isTv ? '' : 'md:pl-56 lg:pl-64'}>
        {route.name === 'home' && <HomePage />}
        {route.name === 'library' && <LibraryPage />}
        {route.name === 'mine' && <StatsPage />}
        {route.name === 'settings' && <SettingsPage />}
        {route.name === 'show' && (
          <div data-force-dark="true">
            <ShowDetailPage rootId={route.rootId} />
          </div>
        )}
        {route.name === 'player' && (
          <div data-force-dark="true">
            <PlayerPage
              rootId={route.rootId}
              seasonKey={route.seasonKey}
              fileId={route.fileId}
              startAt={route.startAt}
              tvChannelId={route.tvChannelId}
              playlistTitle={route.playlistTitle}
              playlistItems={route.playlistItems}
            />
          </div>
        )}
      </main>

      {!isPlayer && (
        <BottomNav
          activeTab={activeTab}
          onChange={switchTab}
          hasUpdateDot={Boolean(availableUpdate)}
          isTv={isTv}
          dark={resolvedTheme === 'dark' || isShowDetail}
        />
      )}
    </div>
  );
};

export const App: React.FC = () => {
  return (
    <CinemaProvider>
      <MainShell />
    </CinemaProvider>
  );
};

export default App;
