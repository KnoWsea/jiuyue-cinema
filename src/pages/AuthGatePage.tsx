import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  ClipboardPaste,
  Eye,
  EyeOff,
  KeyRound,
  Loader2,
  Lock,
  User,
} from 'lucide-react';
import { PetMascot } from '../components/PetMascot';
import { DEFAULT_SYNC_REPO, parseAccountSyncInput } from '../engine/accountSyncService';
import { readClipboardTextSafe } from '../engine/otaService';
import { useCinema } from '../store/useCinemaStore';

interface AuthGatePageProps {
  onSkipGuest: () => void;
}

/**
 * 未登录时默认全屏展示的账号登录 / 注册页（对齐「老丢丢背诵」AuthGatePage）：
 * - 共用私有同步库 KnoWsea/wenzhi-memo-sync，支持直接粘贴背诵 LDD1:... 邀请链接激活
 * - 已有老丢丢背诵账号可直接同用户名密码登录，自动开启个人独立影院观影进度
 */
export const AuthGatePage: React.FC<AuthGatePageProps> = ({ onSkipGuest }) => {
  const { syncConfig, activateSyncByInput, loginAccount, registerAccount, showToast } = useCinema();

  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [syncInput, setSyncInput] = useState('');
  const [editingSyncKey, setEditingSyncKey] = useState(!syncConfig);
  const [autoFilledNotice, setAutoFilledNotice] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const tryApplyClipboardSync = useCallback(
    async (silent = true) => {
      try {
        const txt = await readClipboardTextSafe();
        if (!txt) {
          if (!silent) showToast('请长按下方输入框手动粘贴邀请链接或口令');
          return;
        }
        const parsed = parseAccountSyncInput(txt);
        if (!parsed) {
          if (!silent) showToast('剪贴板里暂未识别到邀请链接');
          return;
        }
        setSyncInput(txt.trim());
        await activateSyncByInput(txt.trim());
        setEditingSyncKey(false);
        setAutoFilledNotice(true);
        showToast('已免填激活家庭同步库，直接登录或注册即可！');
      } catch {
        if (!silent) showToast('请长按下方输入框手动粘贴邀请链接');
      }
    },
    [activateSyncByInput, showToast]
  );

  useEffect(() => {
    if (syncConfig) {
      setEditingSyncKey(false);
      return;
    }
    void tryApplyClipboardSync(true);
    const onFocus = () => {
      if (!syncConfig) void tryApplyClipboardSync(true);
    };
    window.addEventListener('focus', onFocus);
    window.addEventListener('jyc-app-resume', onFocus);
    return () => {
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('jyc-app-resume', onFocus);
    };
  }, [syncConfig, tryApplyClipboardSync]);

  const needSyncInput = !syncConfig || editingSyncKey;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (!username.trim()) {
      setErrorMsg('请输入用户名');
      return;
    }
    if (!password) {
      setErrorMsg('请输入密码');
      return;
    }
    if (mode === 'register') {
      if (password.length < 4) {
        setErrorMsg('密码至少 4 位字符');
        return;
      }
      if (password !== confirmPassword) {
        setErrorMsg('两次输入的密码不一致');
        return;
      }
    }
    if (needSyncInput && !syncInput.trim() && !syncConfig) {
      setErrorMsg('首次使用请先粘贴家人发来的「老丢丢背诵」或「九月影院」邀请链接激活');
      return;
    }

    setSubmitting(true);
    try {
      const overrideSync = needSyncInput && syncInput.trim() ? syncInput.trim() : undefined;
      if (mode === 'login') {
        await loginAccount(username, password, overrideSync);
      } else {
        await registerAccount(username, password, overrideSync);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '操作失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-cinema-paper safe-top safe-bottom flex items-center justify-center px-4 py-6">
      <div className="w-full max-w-sm md:max-w-md space-y-4">
        {/* 头部品牌 */}
        <div className="text-center space-y-1.5">
          <div className="mx-auto flex h-16 w-24 items-center justify-center rounded-3xl bg-[#FFF9F1] border border-[var(--border-soft)] shadow-xs">
            <PetMascot variant="duo" className="h-12 w-[72px]" />
          </div>
          <h1 className="text-2xl font-extrabold tracking-tight text-[#3D261C]">九月影院</h1>
          <p className="text-xs font-bold text-[#8C705F]">
            与「老丢丢背诵」账号互通 · 每人观影进度独立同步
          </p>
        </div>

        {/* 登录 / 注册主卡片 */}
        <form onSubmit={(e) => void handleSubmit(e)} className="bistro-card p-5 space-y-3.5">
          <div className="grid grid-cols-2 gap-1.5 rounded-2xl border border-[var(--border-soft)] bg-[#FFF9F1] p-1">
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => {
                setMode('login');
                setErrorMsg(null);
              }}
              className={`rounded-xl py-2 text-sm font-extrabold transition-all cursor-pointer ${
                mode === 'login' ? 'bg-[var(--primary)] text-white shadow-xs' : 'text-[#8C705F]'
              }`}
            >
              登录
            </button>
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => {
                setMode('register');
                setErrorMsg(null);
              }}
              className={`rounded-xl py-2 text-sm font-extrabold transition-all cursor-pointer ${
                mode === 'register' ? 'bg-[var(--primary)] text-white shadow-xs' : 'text-[#8C705F]'
              }`}
            >
              注册账号
            </button>
          </div>

          {/* 家庭免填激活状态 */}
          {syncConfig && !editingSyncKey ? (
            <div className="flex items-center justify-between gap-2 rounded-2xl border border-[#CBEFD9] bg-[#EFFCF4] px-3 py-2 text-xs">
              <div className="flex items-center gap-1.5 font-bold text-[#217D53] min-w-0">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span className="truncate">
                  {autoFilledNotice ? '已免填激活云同步，直接登录即可' : `已激活同步库 (${syncConfig.repo})`}
                </span>
              </div>
              <button
                type="button"
                data-tv-focusable="true"
                onClick={() => setEditingSyncKey(true)}
                className="shrink-0 font-extrabold text-[#3272D4] cursor-pointer"
              >
                更换
              </button>
            </div>
          ) : (
            <div className="rounded-2xl border border-[#C7DFFC] bg-[#F4F8FF] p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-xs font-extrabold text-[#2B4C7E]">
                  <KeyRound className="h-3.5 w-3.5 text-[#4F92F5]" />
                  <span>粘贴邀请链接激活</span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    data-tv-focusable="true"
                    onClick={() => void tryApplyClipboardSync(false)}
                    className="inline-flex items-center gap-1 text-[11px] font-extrabold text-[#3272D4] cursor-pointer"
                  >
                    <ClipboardPaste className="h-3 w-3" />
                    粘贴激活
                  </button>
                  {syncConfig && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingSyncKey(false);
                        setSyncInput('');
                      }}
                      className="text-[11px] font-bold text-[#8C705F] cursor-pointer"
                    >
                      取消
                    </button>
                  )}
                </div>
              </div>
              <input
                type="text"
                value={syncInput}
                onChange={(e) => setSyncInput(e.target.value)}
                placeholder="粘贴老丢丢背诵 LDD1:... 或九月影院 JYC1:... 链接"
                autoComplete="off"
                spellCheck={false}
                className="w-full rounded-xl border border-[#C7DFFC] bg-white px-3 py-2 text-xs font-semibold text-[#3D261C] placeholder:text-[#B39E8C] outline-none focus:border-[#4F92F5]"
              />
              <p className="text-[11px] font-semibold text-[#5E7BA3] leading-relaxed">
                默认共用 {syncConfig?.repo || DEFAULT_SYNC_REPO}，激活一次永久生效；背诵已注册账号直接填原用户名密码即可登录。
              </p>
            </div>
          )}

          {/* 用户名 */}
          <div className="space-y-1">
            <label className="block text-xs font-extrabold text-[#5D4336]">用户名</label>
            <div className="relative">
              <User className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[#A08A78]" />
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="输入用户名（可直接用背诵账号）"
                autoComplete="username"
                maxLength={20}
                className="w-full rounded-2xl border-2 border-[var(--border-soft)] bg-[#FFF9F1] pl-10 pr-3.5 py-2.5 text-sm font-bold text-[#3D261C] placeholder:text-[#B8A595] outline-none focus:border-[var(--primary)] focus:bg-white"
              />
            </div>
          </div>

          {/* 密码 */}
          <div className="space-y-1">
            <label className="block text-xs font-extrabold text-[#5D4336]">密码</label>
            <div className="relative">
              <Lock className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[#A08A78]" />
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'register' ? '设置至少 4 位密码' : '输入账号密码'}
                autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                className="w-full rounded-2xl border-2 border-[var(--border-soft)] bg-[#FFF9F1] pl-10 pr-10 py-2.5 text-sm font-bold text-[#3D261C] placeholder:text-[#B8A595] outline-none focus:border-[var(--primary)] focus:bg-white"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                aria-label={showPassword ? '隐藏密码' : '显示密码'}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[#A08A78] hover:text-[#3D261C] cursor-pointer"
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {mode === 'register' && (
            <div className="space-y-1">
              <label className="block text-xs font-extrabold text-[#5D4336]">确认密码</label>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 h-4 w-4 text-[#A08A78]" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="再次输入密码"
                  autoComplete="new-password"
                  className="w-full rounded-2xl border-2 border-[var(--border-soft)] bg-[#FFF9F1] pl-10 pr-3.5 py-2.5 text-sm font-bold text-[#3D261C] placeholder:text-[#B8A595] outline-none focus:border-[var(--primary)] focus:bg-white"
                />
              </div>
            </div>
          )}

          {errorMsg && (
            <div className="rounded-xl border border-[#FAD2DB] bg-[#FFF2F5] px-3 py-2 text-xs font-bold text-[#D13352]">
              {errorMsg}
            </div>
          )}

          <button
            type="submit"
            data-tv-focusable="true"
            disabled={submitting}
            className="bistro-btn-primary w-full py-3 text-sm font-extrabold flex items-center justify-center gap-2 disabled:opacity-60"
          >
            {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
            {submitting
              ? mode === 'login'
                ? '正在登录并同步进度…'
                : '正在创建账号…'
              : mode === 'login'
                ? '登录进入影院'
                : '注册并进入影院'}
          </button>
        </form>

        <div className="text-center">
          <button
            type="button"
            data-tv-focusable="true"
            onClick={onSkipGuest}
            className="text-xs font-bold text-[#9A7F6E] hover:text-[#5D4336] underline underline-offset-4 cursor-pointer"
          >
            暂不登录，先以访客模式浏览
          </button>
        </div>
      </div>
    </div>
  );
};
