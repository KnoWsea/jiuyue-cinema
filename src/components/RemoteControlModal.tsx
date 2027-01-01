import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  FastForward,
  Gauge,
  Home,
  Loader2,
  MessageSquarePlus,
  Pause,
  Play,
  Radio,
  Rewind,
  Search,
  Send,
  Shuffle,
  Smartphone,
  Tv,
  Wifi,
  X,
} from 'lucide-react';
import { Cloud189 } from '../engine/cloud189';
import { TV_CHANNELS } from '../engine/discoveryEngine';
import { PRESET_MOMENT_STAMPS } from '../engine/familySocialService';
import { getShowDisplayTitles } from '../engine/library';
import { formatDuration } from '../engine/progressService';
import {
  discoverLanProjectors,
  fetchRemoteState,
  formatRemotePairText,
  loadSavedRemoteTarget,
  parseRemotePairText,
  saveRemoteTarget,
  sendRemoteCommand,
  type RemoteCommandPayload,
  type RemoteDiscoveredDevice,
  type RemotePlayerState,
  type RemoteTargetConfig,
} from '../engine/remoteControlService';
import { searchLibrary } from '../engine/search';
import { useModalBackHandler } from '../engine/backHandlerStack';
import { useCinema } from '../store/useCinemaStore';

interface RemoteControlModalProps {
  open: boolean;
  onClose: () => void;
}

export const RemoteControlModal: React.FC<RemoteControlModalProps> = ({ open, onClose }) => {
  const { isTv, roots, shows, accountSession, showToast } = useCinema();

  useModalBackHandler(open, onClose);

  // ---------------- TV 投影仪端：展示配对信息 ----------------
  const [serverInfo, setServerInfo] = useState<{
    lanIp: string;
    port: number;
    pairCode: string;
    deviceName: string;
    lastRemoteActiveMs: number;
  } | null>(null);
  const [loadingServer, setLoadingServer] = useState(false);

  useEffect(() => {
    if (!open || !isTv) return;
    let alive = true;
    const pull = async () => {
      setLoadingServer(true);
      try {
        const info = await Cloud189.getRemoteServerInfo?.();
        if (alive && info) setServerInfo(info);
      } finally {
        if (alive) setLoadingServer(false);
      }
    };
    void pull();
    const timer = window.setInterval(() => {
      void Cloud189.getRemoteServerInfo?.().then((info) => {
        if (alive && info) setServerInfo(info);
      });
    }, 3000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [isTv, open]);

  // ---------------- 手机 / 电脑端：连接并遥控投影仪 ----------------
  const saved = useMemo(() => loadSavedRemoteTarget(), []);
  const [host, setHost] = useState(saved?.host || '');
  const [port, setPort] = useState(String(saved?.port || 19847));
  const [pairCode, setPairCode] = useState(saved?.pairCode || '');
  const [connectedCfg, setConnectedCfg] = useState<RemoteTargetConfig | null>(null);
  const [remoteState, setRemoteState] = useState<RemotePlayerState | null>(null);
  const [scanning, setScanning] = useState(false);
  const [discovered, setDiscovered] = useState<RemoteDiscoveredDevice[]>([]);
  const [connecting, setConnecting] = useState(false);
  const [connError, setConnError] = useState('');
  const [tab, setTab] = useState<'pad' | 'pick' | 'danmaku'>('pad');
  const [pickQuery, setPickQuery] = useState('');
  const [danmakuText, setDanmakuText] = useState('');
  const [scrubPos, setScrubPos] = useState<number | null>(null);
  const scrubRef = useRef<number | null>(null);

  const connectToTarget = useCallback(
    async (cfg: RemoteTargetConfig) => {
      setConnecting(true);
      setConnError('');
      try {
        const st = await fetchRemoteState(cfg);
        setConnectedCfg(cfg);
        setRemoteState(st);
        saveRemoteTarget(cfg);
        setHost(cfg.host);
        setPort(String(cfg.port));
        setPairCode(cfg.pairCode);
        showToast(`已连接投影仪 ${cfg.deviceName || cfg.host}`);
      } catch (err) {
        setConnError(err instanceof Error ? err.message : '连接投影仪失败，请确认处于同一 Wi-Fi');
      } finally {
        setConnecting(false);
      }
    },
    [showToast]
  );

  // 打开手机端面板时：若有上次保存目标先尝试静默直连，否则自动扫一遍局域网
  useEffect(() => {
    if (!open || isTv) return;
    if (connectedCfg) return;
    const prev = loadSavedRemoteTarget();
    if (prev) {
      void fetchRemoteState(prev)
        .then((st) => {
          setConnectedCfg(prev);
          setRemoteState(st);
        })
        .catch(() => {});
    }
  }, [connectedCfg, isTv, open]);

  // 已连接时每 2 秒轮询投影仪当前播放状态
  useEffect(() => {
    if (!open || isTv || !connectedCfg) return;
    let alive = true;
    const poll = async () => {
      try {
        const st = await fetchRemoteState(connectedCfg);
        if (alive) setRemoteState(st);
      } catch {
        // 偶发丢包忽略
      }
    };
    const timer = window.setInterval(() => void poll(), 2000);
    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, [connectedCfg, isTv, open]);

  const handleScanLan = async () => {
    setScanning(true);
    setConnError('');
    try {
      const res = await discoverLanProjectors();
      setDiscovered(res.devices);
      if (res.devices.length === 1) {
        setHost(res.devices[0].host);
        setPort(String(res.devices[0].port));
        showToast(`已发现 ${res.devices[0].device}，请输入屏幕上的 4 位配对码`);
      } else if (res.devices.length === 0) {
        setConnError('暂未自动扫到投影仪，请确认投影仪已打开四宝影院（v2.2.0+）且连在同一 Wi-Fi，或手动输入 IP');
      }
    } catch {
      setConnError('局域网扫描失败，可手动输入投影仪 IP 与配对码');
    } finally {
      setScanning(false);
    }
  };

  const fireCmd = async (cmd: RemoteCommandPayload, toastMsg?: string) => {
    if (!connectedCfg) return;
    try {
      await sendRemoteCommand(connectedCfg, cmd);
      if (toastMsg) showToast(toastMsg);
      window.setTimeout(() => {
        void fetchRemoteState(connectedCfg)
          .then(setRemoteState)
          .catch(() => {});
      }, 350);
    } catch (err) {
      showToast(err instanceof Error ? err.message : '发送遥控指令失败');
    }
  };

  const pickSearch = useMemo(() => {
    if (!pickQuery.trim()) return null;
    return searchLibrary(roots, shows, pickQuery.trim(), 'fuzzy', 40);
  }, [pickQuery, roots, shows]);

  if (!open) return null;

  // ---------------- 视图 A：投影仪 TV 端配对展示页 ----------------
  if (isTv) {
    const isPairedActive =
      Boolean(serverInfo?.lastRemoteActiveMs) && Date.now() - (serverInfo?.lastRemoteActiveMs || 0) < 20_000;
    const pairText = serverInfo?.lanIp ? formatRemotePairText(serverInfo) : '';

    return (
      <div
        data-tv-modal="true"
        className="fixed inset-0 z-[75] flex items-center justify-center p-4"
        style={{ backgroundColor: 'rgba(8, 14, 24, 0.82)' }}
        onClick={onClose}
      >
        <div
          className="w-full max-w-xl rounded-[28px] border border-white/25 p-6 text-white shadow-2xl backdrop-blur-xl space-y-5"
          style={{ backgroundColor: 'rgba(15, 24, 38, 0.97)' }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5">
              <span className="flex h-11 w-11 items-center justify-center rounded-2xl bg-sky-400/20 border border-sky-300/40 text-sky-300">
                <Smartphone className="h-5 w-5" />
              </span>
              <div>
                <h2 className="text-lg font-extrabold text-white">手机无线遥控器配对</h2>
                <p className="text-xs font-bold text-white/65">
                  在手机四宝影院点「遥控」自动搜索，输入下面 4 位配对码即可搜片、点播、发弹幕
                </p>
              </div>
            </div>
            <button
              type="button"
              data-tv-focusable="true"
              onClick={onClose}
              className="bistro-btn-soft flex h-9 w-9 items-center justify-center"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {loadingServer && !serverInfo ? (
            <div className="py-10 flex items-center justify-center gap-2 text-sm font-bold text-white/75">
              <Loader2 className="h-5 w-5 animate-spin" />
              <span>正在读取局域网遥控地址…</span>
            </div>
          ) : !serverInfo?.lanIp ? (
            <div className="rounded-2xl border border-amber-300/35 bg-amber-400/12 p-4 text-xs font-bold text-amber-100">
              未检测到局域网 Wi-Fi 地址，请确认投影仪已连接家庭 Wi-Fi，并且已安装新版 TV 安装包。
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="rounded-2xl border border-amber-300/40 bg-amber-400/12 p-5 text-center space-y-1.5">
                <div className="text-xs font-extrabold text-amber-200/90">4 位安全配对码</div>
                <div className="text-5xl font-black tracking-[0.22em] text-amber-200 tabular-nums pl-2">
                  {serverInfo.pairCode}
                </div>
                <div className="text-[11px] font-bold text-white/70">
                  {isPairedActive ? '🟢 手机无线遥控已连接' : '⚪ 等待手机连接'}
                </div>
              </div>
              <div className="rounded-2xl border border-white/15 bg-white/6 p-4 flex flex-col justify-center space-y-2.5">
                <div>
                  <div className="text-[11px] font-bold text-white/55">投影仪局域网地址</div>
                  <div className="text-base font-extrabold text-white tabular-nums mt-0.5">
                    {serverInfo.lanIp}:{serverInfo.port}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-bold text-white/55">设备名称</div>
                  <div className="text-xs font-extrabold text-white/90 mt-0.5">{serverInfo.deviceName}</div>
                </div>
                {pairText && (
                  <div className="rounded-xl bg-black/30 px-2.5 py-1.5 text-[10px] font-mono text-white/65 break-all">
                    {pairText}
                  </div>
                )}
              </div>
            </div>
          )}

          <div className="rounded-2xl border border-white/12 bg-white/5 px-4 py-3 text-xs font-bold text-white/75 leading-relaxed">
            💡 配对成功后，关闭此弹窗不影响遥控——手机随时可以直接推送剧集、切换四宝电视台频道、拖动进度条和发吐槽弹幕！
          </div>
        </div>
      </div>
    );
  }

  // ---------------- 视图 B：手机 / 桌面端无线遥控器 ----------------
  const curPos = scrubPos !== null ? scrubPos : remoteState?.position || 0;
  const curDur = remoteState?.duration || 0;

  return (
    <div
      data-tv-modal="true"
      className="fixed inset-0 z-[75] flex items-center justify-center p-3 sm:p-4"
      style={{ backgroundColor: 'rgba(8, 14, 24, 0.80)' }}
      onClick={onClose}
    >
      <div
        className="w-full max-w-lg rounded-[28px] border border-white/20 p-4 sm:p-5 text-white shadow-2xl backdrop-blur-xl flex flex-col max-h-[90vh] space-y-3.5"
        style={{ backgroundColor: 'rgba(15, 24, 38, 0.97)' }}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-2xl bg-sky-400/20 border border-sky-300/40 text-sky-300">
              <Smartphone className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-extrabold text-white truncate">投影仪无线遥控器</h2>
              <div className="text-[11px] font-bold text-white/65 truncate">
                {connectedCfg
                  ? `🟢 已连接 ${connectedCfg.deviceName || connectedCfg.host}:${connectedCfg.port}`
                  : '同一 Wi-Fi 秒连投影仪，手机搜片打字发弹幕'}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {connectedCfg && (
              <button
                type="button"
                onClick={() => {
                  setConnectedCfg(null);
                  setRemoteState(null);
                }}
                className="rounded-xl border border-white/18 bg-white/8 px-2.5 py-1.5 text-[11px] font-extrabold text-white/80 cursor-pointer"
              >
                换设备
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="bistro-btn-soft flex h-8 w-8 items-center justify-center"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {!connectedCfg ? (
          <div className="space-y-3 overflow-y-auto">
            <button
              type="button"
              disabled={scanning}
              onClick={() => void handleScanLan()}
              className="bistro-btn-primary w-full py-2.5 text-xs sm:text-sm font-extrabold inline-flex items-center justify-center gap-2 disabled:opacity-60"
            >
              {scanning ? <Loader2 className="h-4 w-4 animate-spin" /> : <Wifi className="h-4 w-4" />}
              <span>{scanning ? '正在搜索局域网内的四宝投影仪…' : '一键搜索局域网投影仪'}</span>
            </button>

            {discovered.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-[11px] font-bold text-emerald-200">发现以下设备（点选自动填入 IP）：</div>
                {discovered.map((d) => (
                  <button
                    key={`${d.host}:${d.port}`}
                    type="button"
                    onClick={() => {
                      setHost(d.host);
                      setPort(String(d.port));
                    }}
                    className={`w-full flex items-center justify-between rounded-2xl border px-3.5 py-2.5 text-left cursor-pointer ${
                      host === d.host
                        ? 'border-emerald-300/60 bg-emerald-400/18'
                        : 'border-white/15 bg-white/7 hover:bg-white/12'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <Tv className="h-4 w-4 text-sky-300" />
                      <div>
                        <div className="text-xs font-extrabold text-white">{d.device}</div>
                        <div className="text-[10.5px] font-bold text-white/65 tabular-nums">
                          {d.host}:{d.port}
                        </div>
                      </div>
                    </div>
                    <span className="text-[11px] font-extrabold text-emerald-200">选中</span>
                  </button>
                ))}
              </div>
            )}

            <form
              onSubmit={(e) => {
                e.preventDefault();
                const parsed = parseRemotePairText(host);
                if (parsed) {
                  void connectToTarget(parsed);
                  return;
                }
                if (!host.trim() || !pairCode.trim()) {
                  setConnError('请先填写投影仪 IP 与 4 位配对码');
                  return;
                }
                void connectToTarget({
                  host: host.trim(),
                  port: Number(port) || 19847,
                  pairCode: pairCode.trim(),
                  deviceName: discovered.find((d) => d.host === host.trim())?.device,
                });
              }}
              className="rounded-2xl border border-white/14 bg-white/6 p-3.5 space-y-2.5"
            >
              <div className="grid grid-cols-3 gap-2">
                <div className="col-span-2">
                  <label className="text-[10.5px] font-bold text-white/65">投影仪 IP（或粘贴配对口令）</label>
                  <input
                    type="text"
                    value={host}
                    onChange={(e) => {
                      const v = e.target.value;
                      const parsed = parseRemotePairText(v);
                      if (parsed) {
                        setHost(parsed.host);
                        setPort(String(parsed.port));
                        setPairCode(parsed.pairCode);
                      } else {
                        setHost(v);
                      }
                    }}
                    placeholder="如 192.168.1.88"
                    className="mt-1 w-full rounded-xl border border-white/20 bg-black/35 px-3 py-2 text-xs font-bold text-white placeholder:text-white/40 outline-none focus:border-sky-300"
                  />
                </div>
                <div>
                  <label className="text-[10.5px] font-bold text-white/65">端口</label>
                  <input
                    type="text"
                    value={port}
                    onChange={(e) => setPort(e.target.value)}
                    placeholder="19847"
                    className="mt-1 w-full rounded-xl border border-white/20 bg-black/35 px-2.5 py-2 text-xs font-bold text-white tabular-nums outline-none focus:border-sky-300"
                  />
                </div>
              </div>
              <div>
                <label className="text-[10.5px] font-bold text-white/65">投影仪屏幕上的 4 位配对码</label>
                <input
                  type="text"
                  inputMode="numeric"
                  maxLength={4}
                  value={pairCode}
                  onChange={(e) => setPairCode(e.target.value.replace(/\D/g, '').slice(0, 4))}
                  placeholder="在投影仪顶栏点「手机遥控」查看 4 位数字"
                  className="mt-1 w-full rounded-xl border border-white/20 bg-black/35 px-3 py-2 text-sm font-extrabold tracking-widest text-amber-200 placeholder:tracking-normal placeholder:font-bold placeholder:text-xs placeholder:text-white/40 outline-none focus:border-amber-300"
                />
              </div>
              {connError && <div className="text-[11px] font-bold text-rose-300">{connError}</div>}
              <button
                type="submit"
                disabled={connecting}
                className="w-full rounded-xl bg-emerald-500 hover:bg-emerald-400 text-[#0A1622] py-2.5 text-xs font-extrabold cursor-pointer disabled:opacity-60"
              >
                {connecting ? '连接中…' : '立即配对连接'}
              </button>
            </form>
          </div>
        ) : (
          <>
            {/* 顶部三栏切换 */}
            <div className="grid grid-cols-3 gap-1.5 rounded-2xl bg-white/8 p-1 border border-white/12">
              {(
                [
                  { k: 'pad', label: '遥控面板' },
                  { k: 'pick', label: '搜片 & 换台' },
                  { k: 'danmaku', label: '发弹幕上屏' },
                ] as const
              ).map((t) => (
                <button
                  key={t.k}
                  type="button"
                  onClick={() => setTab(t.k)}
                  className={`rounded-xl py-2 text-xs font-extrabold transition-all cursor-pointer ${
                    tab === t.k ? 'bg-white text-[#141E2B] shadow' : 'text-white/75 hover:text-white'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>

            {/* 面板 1：遥控器 */}
            {tab === 'pad' && (
              <div className="space-y-3.5 overflow-y-auto">
                <div className="rounded-2xl border border-white/14 bg-white/7 p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[11px] font-extrabold text-amber-200 truncate">
                        {remoteState?.tvChannelName
                          ? `📺 ${remoteState.tvChannelName}`
                          : remoteState?.showTitle || '投影仪当前空闲'}
                      </div>
                      <div className="text-sm font-extrabold text-white truncate mt-0.5">
                        {remoteState?.title || '去「搜片 & 换台」点选一集直接推送播放'}
                      </div>
                    </div>
                    <span className="shrink-0 rounded-full bg-white/12 px-2 py-0.5 text-[10px] font-extrabold text-white/85 tabular-nums">
                      {remoteState?.speed || 1}x
                    </span>
                  </div>

                  {curDur > 0 && (
                    <div className="space-y-1">
                      <input
                        type="range"
                        min={0}
                        max={Math.max(1, Math.floor(curDur))}
                        value={Math.floor(curPos)}
                        onChange={(e) => {
                          const v = Number(e.target.value);
                          scrubRef.current = v;
                          setScrubPos(v);
                        }}
                        onMouseUp={() => {
                          if (scrubRef.current !== null) {
                            const t = scrubRef.current;
                            scrubRef.current = null;
                            setScrubPos(null);
                            void fireCmd({ action: 'seek', position: t });
                          }
                        }}
                        onTouchEnd={() => {
                          if (scrubRef.current !== null) {
                            const t = scrubRef.current;
                            scrubRef.current = null;
                            setScrubPos(null);
                            void fireCmd({ action: 'seek', position: t });
                          }
                        }}
                        className="w-full accent-amber-300 cursor-pointer"
                      />
                      <div className="flex justify-between text-[10.5px] font-bold text-white/65 tabular-nums">
                        <span>{formatDuration(curPos)}</span>
                        <span>{formatDuration(curDur)}</span>
                      </div>
                    </div>
                  )}
                </div>

                {/* 主控按钮区 */}
                <div className="grid grid-cols-3 gap-2.5">
                  <button
                    type="button"
                    onClick={() => void fireCmd({ action: 'seek_by', delta: -15 })}
                    className="rounded-2xl border border-white/15 bg-white/8 hover:bg-white/16 py-3.5 flex flex-col items-center gap-1 text-xs font-extrabold cursor-pointer"
                  >
                    <Rewind className="h-5 w-5" />
                    <span>-15秒</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void fireCmd({ action: 'toggle_play' })}
                    className="rounded-2xl bg-white text-[#141E2B] py-3.5 flex flex-col items-center gap-1 text-xs font-extrabold shadow-lg cursor-pointer"
                  >
                    {remoteState?.playing ? <Pause className="h-5 w-5 fill-current" /> : <Play className="h-5 w-5 fill-current" />}
                    <span>{remoteState?.playing ? '暂停' : '播放'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void fireCmd({ action: 'seek_by', delta: 15 })}
                    className="rounded-2xl border border-white/15 bg-white/8 hover:bg-white/16 py-3.5 flex flex-col items-center gap-1 text-xs font-extrabold cursor-pointer"
                  >
                    <FastForward className="h-5 w-5" />
                    <span>+15秒</span>
                  </button>
                </div>

                <div className="grid grid-cols-4 gap-2">
                  <button
                    type="button"
                    onClick={() => void fireCmd({ action: 'cycle_speed' })}
                    className="rounded-2xl border border-white/15 bg-white/8 hover:bg-white/15 py-2.5 flex flex-col items-center gap-1 text-[11px] font-extrabold cursor-pointer"
                  >
                    <Gauge className="h-4 w-4 text-amber-300" />
                    <span>倍速</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void fireCmd({ action: 'channel_step', step: -1 })}
                    className="rounded-2xl border border-white/15 bg-white/8 hover:bg-white/15 py-2.5 flex flex-col items-center gap-1 text-[11px] font-extrabold cursor-pointer"
                  >
                    <ChevronUp className="h-4 w-4 text-sky-300" />
                    <span>上一台</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void fireCmd({ action: 'channel_step', step: 1 })}
                    className="rounded-2xl border border-white/15 bg-white/8 hover:bg-white/15 py-2.5 flex flex-col items-center gap-1 text-[11px] font-extrabold cursor-pointer"
                  >
                    <ChevronDown className="h-4 w-4 text-sky-300" />
                    <span>下一台</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void fireCmd({ action: 'channel_next_ep' })}
                    className="rounded-2xl border border-white/15 bg-white/8 hover:bg-white/15 py-2.5 flex flex-col items-center gap-1 text-[11px] font-extrabold cursor-pointer"
                  >
                    <Shuffle className="h-4 w-4 text-violet-300" />
                    <span>换一集</span>
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => void fireCmd({ action: 'go_back' })}
                    className="rounded-2xl border border-white/15 bg-white/6 hover:bg-white/12 py-2.5 inline-flex items-center justify-center gap-1.5 text-xs font-extrabold cursor-pointer"
                  >
                    <ChevronLeft className="h-4 w-4" />
                    <span>返回上一页</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void fireCmd({ action: 'go_home' })}
                    className="rounded-2xl border border-white/15 bg-white/6 hover:bg-white/12 py-2.5 inline-flex items-center justify-center gap-1.5 text-xs font-extrabold cursor-pointer"
                  >
                    <Home className="h-4 w-4" />
                    <span>投影仪回主页</span>
                  </button>
                </div>
              </div>
            )}

            {/* 面板 2：手机搜片点播 & 一键换四宝电视台 */}
            {tab === 'pick' && (
              <div className="flex-1 overflow-y-auto space-y-3 pr-0.5">
                <div className="space-y-1.5">
                  <div className="text-[11px] font-extrabold text-amber-200 flex items-center gap-1">
                    <Radio className="h-3.5 w-3.5" />
                    <span>一键推给投影仪 · 四宝电视台换台</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {TV_CHANNELS.map((ch) => (
                      <button
                        key={ch.id}
                        type="button"
                        onClick={() =>
                          void fireCmd({ action: 'open_tv', channelId: ch.id }, `已让投影仪切到 ${ch.name}`)
                        }
                        className="rounded-xl border border-white/15 bg-white/8 hover:bg-white/18 px-2.5 py-1.5 text-[11px] font-extrabold text-white cursor-pointer"
                      >
                        {ch.emoji} {ch.shortName}
                      </button>
                    ))}
                  </div>
                </div>

                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-white/50" />
                  <input
                    type="text"
                    value={pickQuery}
                    onChange={(e) => setPickQuery(e.target.value)}
                    placeholder="手机打字搜剧集/嘉宾/日期，点一下推上投影仪…"
                    className="w-full rounded-2xl border border-white/20 bg-black/35 pl-9 pr-3 py-2 text-xs font-bold text-white placeholder:text-white/45 outline-none focus:border-sky-300"
                  />
                </div>

                {pickSearch && pickSearch.episodes.length > 0 ? (
                  <div className="space-y-1.5">
                    {pickSearch.episodes.slice(0, 24).map(({ show, season, episode }) => {
                      const showName = getShowDisplayTitles(show.root.name, show.meta).primary;
                      return (
                        <button
                          key={episode.fileId}
                          type="button"
                          onClick={() =>
                            void fireCmd(
                              {
                                action: 'play_episode',
                                rootId: show.root.id,
                                seasonKey: season.key,
                                fileId: episode.fileId,
                              },
                              `已推送《${episode.title}》到投影仪播放`
                            )
                          }
                          className="w-full rounded-2xl border border-white/12 bg-white/6 hover:bg-white/14 px-3 py-2.5 text-left flex items-center justify-between gap-2 cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-extrabold text-white truncate">{episode.title}</div>
                            <div className="text-[10.5px] font-bold text-white/60 truncate">
                              {showName} · {season.label}
                              {episode.date ? ` · ${episode.date}` : ''}
                            </div>
                          </div>
                          <span className="shrink-0 rounded-full bg-white text-[#141E2B] px-2.5 py-1 text-[10.5px] font-extrabold">
                            推送
                          </span>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="rounded-2xl border border-white/10 bg-white/4 p-4 text-center text-[11.5px] font-bold text-white/65">
                    {pickQuery.trim()
                      ? '未找到匹配剧集，换个关键词试试'
                      : '输入任意节目名、年份或标题关键词，用手机打字比投影仪遥控器快十倍！'}
                  </div>
                )}
              </div>
            )}

            {/* 面板 3：手机舒服打字发弹幕到投影仪 */}
            {tab === 'danmaku' && (
              <div className="space-y-3 overflow-y-auto">
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    const clean = danmakuText.trim();
                    if (!clean) return;
                    void fireCmd(
                      { action: 'send_danmaku', text: clean, author: accountSession?.username },
                      '弹幕已飞上投影仪屏幕！'
                    );
                    setDanmakuText('');
                  }}
                  className="flex items-center gap-2"
                >
                  <input
                    type="text"
                    maxLength={50}
                    value={danmakuText}
                    onChange={(e) => setDanmakuText(e.target.value)}
                    placeholder="输入吐槽弹幕，实时飘过投影仪大屏…"
                    className="flex-1 rounded-2xl border border-white/20 bg-black/35 px-3.5 py-2.5 text-xs font-bold text-white placeholder:text-white/45 outline-none focus:border-amber-300"
                  />
                  <button
                    type="submit"
                    disabled={!danmakuText.trim()}
                    className="bistro-btn-primary px-3.5 py-2.5 text-xs font-extrabold inline-flex items-center gap-1 disabled:opacity-45 shrink-0"
                  >
                    <Send className="h-3.5 w-3.5" />
                    <span>发射</span>
                  </button>
                </form>

                <div className="space-y-1.5">
                  <div className="text-[11px] font-bold text-white/65 flex items-center gap-1">
                    <MessageSquarePlus className="h-3.5 w-3.5 text-amber-300" />
                    <span>一键发射快捷弹幕：</span>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {PRESET_MOMENT_STAMPS.map((st) => (
                      <button
                        key={st.label}
                        type="button"
                        onClick={() =>
                          void fireCmd(
                            { action: 'send_danmaku', text: st.text, author: accountSession?.username },
                            '弹幕已发射！'
                          )
                        }
                        className="rounded-xl border border-white/15 bg-white/8 hover:bg-amber-400/20 px-2.5 py-1.5 text-xs font-extrabold text-white cursor-pointer"
                      >
                        {st.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
};
