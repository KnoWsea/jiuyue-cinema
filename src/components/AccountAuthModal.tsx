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
  X,
} from 'lucide-react';
import { DEFAULT_SYNC_REPO, parseAccountSyncInput } from '../engine/accountSyncService';
import { readClipboardTextSafe } from '../engine/otaService';
import { useCinema } from '../store/useCinemaStore';
import { PetMascot } from './PetMascot';

interface AccountAuthModalProps {
  open: boolean;
  onClose: () => void;
}

/**
 * 与「老丢丢背诵」完全一致的账号登录 / 注册弹窗：
 * - 共用私有同步库 KnoWsea/wenzhi-memo-sync（影院数据存 cinema/<user>.json，绝不覆盖背诵记录）
 * - 支持直接用背诵已注册账号登录，也支持粘贴背诵的 LDD1:... 或影院的 JYC1:... 链接免填激活
 */
export const AccountAuthModal: React.FC<AccountAuthModalProps> = ({ open, onClose }) => {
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
          if (!silent) showToast('剪贴板里暂未识别到邀请链接或同步口令');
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
    if (!open) return;
    setErrorMsg(null);
    if (syncConfig) {
      setEditingSyncKey(false);
      return;
    }
    setEditingSyncKey(true);
    void tryApplyClipboardSync(true);
  }, [open, syncConfig, tryApplyClipboardSync]);

  if (!open) return null;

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
      setErrorMsg('首次登录请先粘贴「老丢丢背诵」或「九月影院」的邀请链接激活（仅需一次）');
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
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '操作失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      data-tv-modal="true"
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/55 backdrop-blur-xs p-4 overflow-y-auto"
      onClick={onClose}
    >
      <div
        className="w-full max-w-sm bistro-card p-5 space-y-4 relative my-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          data-tv-focusable="true"
          onClick={onClose}
          className="absolute right-3.5 top-3.5 flex h-8 w-8 items-center justify-center rounded-full bg-[#FFF3E4] text-[#8C705F] hover:text-[#3D261C] cursor-pointer"
          aria-label="关闭"
        >
          <X className="h-4 w-4" />
        </button>

        <div className="text-center space-y-1.5 pt-1">
          <PetMascot variant="duo" className="h-12 w-[72px] mx-auto" />
          <h2 className="text-lg font-extrabold text-[#3D261C]">账号登录 / 注册</h2>
          <p className="text-[11px] font-bold text-[#8C705F]">
            与「老丢丢背诵」同库互通 · 每人观影进度独立保存
          </p>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-3.5">
          {/* 模式切换 */}
          <div className="grid grid-cols-2 gap-1.5 rounded-2xl border border-[var(--border-soft)] bg-[#FFF9F1] p-1">
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => {
                setMode('login');
                setErrorMsg(null);
              }}
              className={`rounded-xl py-2 text-xs font-extrabold transition-all cursor-pointer ${
                mode === 'login' ? 'bg-[var(--primary)] text-white shadow-xs' : 'text-[#8C705F]'
              }`}
            >
              登录账号
            </button>
            <button
              type="button"
              data-tv-focusable="true"
              onClick={() => {
                setMode('register');
                setErrorMsg(null);
              }}
              className={`rounded-xl py-2 text-xs font-extrabold transition-all cursor-pointer ${
                mode === 'register' ? 'bg-[var(--primary)] text-white shadow-xs' : 'text-[#8C705F]'
              }`}
            >
              注册新账号
            </button>
          </div>

          {/* 家庭同步库激活状态 */}
          {syncConfig && !editingSyncKey ? (
            <div className="flex items-center justify-between gap-2 rounded-2xl border border-[#CBEFD9] bg-[#EFFCF4] px-3 py-2 text-[11px]">
              <div className="flex items-center gap-1.5 font-bold text-[#217D53] min-w-0">
                <CheckCircle2 className="h-4 w-4 shrink-0" />
                <span className="truncate">
                  {autoFilledNotice ? '已免填激活云同步，直接登录即可' : `已连同库 ${syncConfig.repo}`}
                </span>
              </div>
              <button
                type="button"
                onClick={() => setEditingSyncKey(true)}
                className="shrink-0 font-extrabold text-[#3272D4] cursor-pointer"
              >
                更换
              </button>
            </div>
          ) : (
            <div className="rounded-2xl border border-[#C7DFFC] bg-[#F4F8FF] p-3 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 text-[11px] font-extrabold text-[#2B4C7E]">
                  <KeyRound className="h-3.5 w-3.5 text-[#4F92F5]" />
                  <span>粘贴背诵 / 影院邀请链接激活</span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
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
                placeholder="粘贴 LDD1:... / JYC1:... 链接或 GitHub Token"
                autoComplete="off"
                spellCheck={false}
                className="w-full rounded-xl border border-[#C7DFFC] bg-white px-3 py-2 text-xs font-semibold text-[#3D261C] placeholder:text-[#B39E8C] outline-none focus:border-[#4F92F5]"
              />
              <p className="text-[10px] font-semibold text-[#5E7BA3] leading-relaxed">
                直接粘贴「老丢丢背诵 → 邀请家人」复制的链接即可免填激活（默认共用 {syncConfig?.repo || DEFAULT_SYNC_REPO}，与背诵记录隔离存放不冲突）。
              </p>
            </div>
          )}

          {/* 用户名 */}
          <div className="space-y-1">
            <label className="block text-xs font-extrabold text-[#5D4336]">用户名</label>
            <div className="relative">
              <User className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#A08A78]" />
              <input
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="支持直接输入老丢丢背诵用户名"
                autoComplete="username"
                maxLength={20}
                className="w-full rounded-2xl border-2 border-[var(--border-soft)] bg-[#FFF9F1] pl-9 pr-3 py-2.5 text-sm font-bold text-[#3D261C] placeholder:text-[#B8A595] outline-none focus:border-[var(--primary)] focus:bg-white"
              />
            </div>
          </div>

          {/* 密码 */}
          <div className="space-y-1">
            <label className="block text-xs font-extrabold text-[#5D4336]">密码</label>
            <div className="relative">
              <Lock className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#A08A78]" />
              <input
                type={showPassword ? 'text' : 'password'}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={mode === 'register' ? '设置至少 4 位密码' : '输入账号密码'}
                autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
                className="w-full rounded-2xl border-2 border-[var(--border-soft)] bg-[#FFF9F1] pl-9 pr-10 py-2.5 text-sm font-bold text-[#3D261C] placeholder:text-[#B8A595] outline-none focus:border-[var(--primary)] focus:bg-white"
              />
              <button
                type="button"
                onClick={() => setShowPassword((v) => !v)}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-[#A08A78] cursor-pointer"
                aria-label={showPassword ? '隐藏密码' : '显示密码'}
              >
                {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
          </div>

          {mode === 'register' && (
            <div className="space-y-1">
              <label className="block text-xs font-extrabold text-[#5D4336]">确认密码</label>
              <div className="relative">
                <Lock className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-[#A08A78]" />
                <input
                  type={showPassword ? 'text' : 'password'}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="再次输入密码"
                  autoComplete="new-password"
                  className="w-full rounded-2xl border-2 border-[var(--border-soft)] bg-[#FFF9F1] pl-9 pr-3 py-2.5 text-sm font-bold text-[#3D261C] placeholder:text-[#B8A595] outline-none focus:border-[var(--primary)] focus:bg-white"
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
                ? '登录并同步我的进度'
                : '注册并开启云端同步'}
          </button>
        </form>
      </div>
    </div>
  );
};
