import React, { useState } from 'react';
import { AccountAuthModal } from './components/AccountAuthModal';
import { BottomNav, type CinemaTab } from './components/BottomNav';
import { CinemaUpdateBanner } from './components/CinemaUpdateBanner';
import { AuthGatePage } from './pages/AuthGatePage';
import { HomePage } from './pages/HomePage';
import { LibraryPage } from './pages/LibraryPage';
import { PlayerPage } from './pages/PlayerPage';
import { SettingsPage } from './pages/SettingsPage';
import { ShowDetailPage } from './pages/ShowDetailPage';
import { CinemaProvider, useCinema } from './store/useCinemaStore';

const MainShell: React.FC = () => {
  const {
    isTv,
    route,
    switchTab,
    toastMessage,
    availableUpdate,
    accountSession,
    accountModalOpen,
    closeAccountModal,
  } = useCinema();

  const [guestSkipped, setGuestSkipped] = useState(false);

  // 未登录账号时默认先展示登录页（与老丢丢背诵一致），保留访客跳过入口方便临时使用
  const showAuthGate = !accountSession && !guestSkipped;

  const isPlayer = route.name === 'player';
  const isShowDetail = route.name === 'show';
  const activeTab: CinemaTab =
    route.name === 'library' ? 'library' : route.name === 'settings' ? 'settings' : 'home';

  if (showAuthGate) {
    return (
      <div className="min-h-screen bg-cinema-paper relative">
        <CinemaUpdateBanner />
        {toastMessage && (
          <div className="fixed inset-x-0 bottom-10 z-[80] flex justify-center px-4 pointer-events-none">
            <div className="rounded-2xl bg-[#3D261C]/92 px-4 py-2.5 text-xs font-bold text-[#FFF9F1] shadow-lg backdrop-blur-xs max-w-sm text-center">
              {toastMessage}
            </div>
          </div>
        )}
        <AuthGatePage onSkipGuest={() => setGuestSkipped(true)} />
      </div>
    );
  }

  return (
    <div
      className={`min-h-screen relative ${
        isShowDetail ? 'bg-[#101A26]' : 'bg-cinema-paper safe-top'
      }`}
    >
      {!isPlayer && <CinemaUpdateBanner />}
      <AccountAuthModal open={accountModalOpen} onClose={closeAccountModal} />

      {toastMessage && (
        <div className="fixed inset-x-0 bottom-28 md:bottom-16 z-[60] flex justify-center px-4 pointer-events-none">
          <div className="rounded-2xl bg-[#3D261C]/92 px-4 py-2.5 text-xs font-bold text-[#FFF9F1] shadow-lg backdrop-blur-xs max-w-sm text-center">
            {toastMessage}
          </div>
        </div>
      )}

      <main className={isPlayer ? '' : isTv ? 'pl-56 lg:pl-64' : 'md:pl-56 lg:pl-64'}>
        {route.name === 'home' && <HomePage />}
        {route.name === 'library' && <LibraryPage />}
        {route.name === 'settings' && <SettingsPage />}
        {route.name === 'show' && <ShowDetailPage rootId={route.rootId} />}
        {route.name === 'player' && (
          <PlayerPage rootId={route.rootId} seasonKey={route.seasonKey} fileId={route.fileId} />
        )}
      </main>

      {!isPlayer && (
        <BottomNav
          activeTab={activeTab}
          onChange={switchTab}
          hasUpdateDot={Boolean(availableUpdate)}
          isTv={isTv}
          dark={isShowDetail}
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
