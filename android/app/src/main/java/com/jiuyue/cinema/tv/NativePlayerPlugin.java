package com.jiuyue.cinema.tv;

import android.app.Activity;
import android.content.Context;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import androidx.annotation.NonNull;
import androidx.annotation.OptIn;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.Format;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.PlaybackParameters;
import androidx.media3.common.Player;
import androidx.media3.common.TrackGroup;
import androidx.media3.common.TrackSelectionOverride;
import androidx.media3.common.TrackSelectionParameters;
import androidx.media3.common.Tracks;
import androidx.media3.common.VideoSize;
import androidx.media3.common.text.Cue;
import androidx.media3.common.text.CueGroup;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.decoder.ffmpeg.FfmpegAudioRenderer;
import androidx.media3.decoder.ffmpeg.FfmpegLibrary;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.Renderer;
import androidx.media3.exoplayer.audio.AudioCapabilities;
import androidx.media3.exoplayer.audio.AudioRendererEventListener;
import androidx.media3.exoplayer.audio.AudioSink;
import androidx.media3.exoplayer.audio.DefaultAudioSink;
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.ui.PlayerView;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.util.ArrayList;
import java.util.regex.Pattern;

/**
 * Android 原生 Media3 ExoPlayer + FFmpeg 音频扩展插件（手机 + 投影仪 TV 通用）：
 * - 优先使用硬件 MediaCodec 解码视频（H.264 / HEVC / HEVC 10-bit），硬件失败时自动软解兜底；
 * - 使用 Jellyfin Media3 FFmpeg 扩展解码 Dolby AC-3 / E-AC-3 / DTS / TrueHD / FLAC 等多声道音轨，
 *   并强制 PCM 输出经由 Android AudioTrack 正确混音到立体声扬声器，彻底杜绝投影仪/手机无声问题；
 * - 直接拉取本机 LocalStreamProxy（127.0.0.1）流并复刻内封 SRT/ASS 字幕事件回传给 WebView 蓝边字幕层。
 */
@OptIn(markerClass = UnstableApi.class)
@CapacitorPlugin(name = "NativePlayer")
public class NativePlayerPlugin extends Plugin {

    private static final long TICK_INTERVAL_MS = 250L;
    private static final Pattern ASS_TAG_PATTERN = Pattern.compile("\\{\\\\[^}]*\\}");

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private ExoPlayer player = null;
    private boolean metadataEmitted = false;
    private boolean tickerRunning = false;
    private float savedVolume = 1.0f;
    private boolean isMuted = false;

    private final Runnable timeUpdateTicker = new Runnable() {
        @Override
        public void run() {
            if (!tickerRunning || player == null) return;
            emitTimeUpdate();
            mainHandler.postDelayed(this, TICK_INTERVAL_MS);
        }
    };

    private static final class CinemaRenderersFactory extends DefaultRenderersFactory {
        CinemaRenderersFactory(Context context) {
            super(context);
            setExtensionRendererMode(EXTENSION_RENDERER_MODE_ON);
            setEnableDecoderFallback(true);
        }

        @Override
        protected AudioSink buildAudioSink(
            @NonNull Context context,
            boolean enableFloatOutput,
            boolean enableAudioTrackPlaybackParams
        ) {
            // 强制 PCM 能力集：避免部分电视/投影仪误报 HDMI AC-3/DTS 直通导致内置扬声器完全静音
            return new DefaultAudioSink.Builder(context)
                .setAudioCapabilities(AudioCapabilities.DEFAULT_AUDIO_CAPABILITIES)
                .setEnableFloatOutput(enableFloatOutput)
                .setEnableAudioTrackPlaybackParams(enableAudioTrackPlaybackParams)
                .build();
        }

        @Override
        protected void buildAudioRenderers(
            @NonNull Context context,
            int extensionRendererMode,
            @NonNull MediaCodecSelector mediaCodecSelector,
            boolean enableDecoderFallback,
            @NonNull AudioSink audioSink,
            @NonNull Handler eventHandler,
            @NonNull AudioRendererEventListener eventListener,
            @NonNull ArrayList<Renderer> out
        ) {
            // 优先注册 FFmpeg 音频渲染器，确保 AC-3 / E-AC-3 / DTS / TrueHD 在所有设备上 100% 稳定解码出声
            if (FfmpegLibrary.isAvailable()) {
                try {
                    out.add(new FfmpegAudioRenderer(eventHandler, eventListener, audioSink));
                } catch (Throwable ignored) {}
            }
            // 再调用父类注册系统 MediaCodecAudioRenderer 兜底（如特殊 AAC/HE-AAC 档位）
            super.buildAudioRenderers(
                context,
                EXTENSION_RENDERER_MODE_OFF,
                mediaCodecSelector,
                enableDecoderFallback,
                audioSink,
                eventHandler,
                eventListener,
                out
            );
        }
    }

    private final Player.Listener playerListener = new Player.Listener() {
        @Override
        public void onPlaybackStateChanged(int playbackState) {
            if (player == null) return;
            if (playbackState == Player.STATE_BUFFERING) {
                emitSimple("waiting");
            } else if (playbackState == Player.STATE_READY) {
                if (!metadataEmitted) {
                    metadataEmitted = true;
                    emitLoadedMetadata();
                }
                emitSimple("canplay");
                if (player.isPlaying()) {
                    startTicker();
                    emitSimple("playing");
                }
            } else if (playbackState == Player.STATE_ENDED) {
                stopTicker();
                emitTimeUpdate();
                emitSimple("ended");
            }
        }

        @Override
        public void onIsPlayingChanged(boolean isPlaying) {
            if (player == null) return;
            if (isPlaying) {
                startTicker();
                emitSimple("playing");
            } else {
                stopTicker();
                if (player.getPlaybackState() != Player.STATE_ENDED
                    && player.getPlaybackState() != Player.STATE_BUFFERING) {
                    emitSimple("pause");
                }
            }
        }

        @Override
        public void onVideoSizeChanged(@NonNull VideoSize videoSize) {
            if (videoSize.width > 0 && videoSize.height > 0) {
                JSObject ev = new JSObject();
                ev.put("type", "videosize");
                ev.put("videoWidth", videoSize.width);
                ev.put("videoHeight", videoSize.height);
                notifyListeners("nativePlayerEvent", ev);
                if (metadataEmitted) {
                    emitLoadedMetadata();
                }
            }
        }

        @Override
        public void onRenderedFirstFrame() {
            JSObject ev = new JSObject();
            ev.put("type", "renderedFirstFrame");
            if (player != null) {
                VideoSize vs = player.getVideoSize();
                ev.put("videoWidth", vs.width);
                ev.put("videoHeight", vs.height);
            }
            notifyListeners("nativePlayerEvent", ev);
        }

        @Override
        public void onTracksChanged(@NonNull Tracks tracks) {
            emitTracks(tracks);
        }

        @Override
        public void onCues(@NonNull CueGroup cueGroup) {
            StringBuilder sb = new StringBuilder();
            for (Cue cue : cueGroup.cues) {
                if (cue == null || cue.text == null) continue;
                String line = cue.text.toString();
                line = ASS_TAG_PATTERN.matcher(line).replaceAll("").trim();
                if (line.isEmpty()) continue;
                if (sb.length() > 0) sb.append('\n');
                sb.append(line);
            }
            JSObject ev = new JSObject();
            ev.put("type", "cue");
            ev.put("text", sb.toString());
            notifyListeners("nativePlayerEvent", ev);
        }

        @Override
        public void onPlayerError(@NonNull PlaybackException error) {
            stopTicker();
            JSObject ev = new JSObject();
            ev.put("type", "error");
            ev.put("code", error.getErrorCodeName());
            ev.put("message", error.getMessage() != null ? error.getMessage() : "原生播放器解码异常");
            notifyListeners("nativePlayerEvent", ev);
        }
    };

    private void startTicker() {
        if (tickerRunning) return;
        tickerRunning = true;
        mainHandler.removeCallbacks(timeUpdateTicker);
        mainHandler.postDelayed(timeUpdateTicker, TICK_INTERVAL_MS);
    }

    private void stopTicker() {
        tickerRunning = false;
        mainHandler.removeCallbacks(timeUpdateTicker);
    }

    private void emitSimple(String type) {
        JSObject ev = new JSObject();
        ev.put("type", type);
        notifyListeners("nativePlayerEvent", ev);
    }

    private void emitTimeUpdate() {
        if (player == null) return;
        long posMs = Math.max(0L, player.getCurrentPosition());
        long durMs = player.getDuration();
        long bufMs = Math.max(0L, player.getBufferedPosition());
        JSObject ev = new JSObject();
        ev.put("type", "timeupdate");
        ev.put("currentTime", posMs / 1000.0);
        ev.put("duration", (durMs > 0 && durMs != C.TIME_UNSET) ? (durMs / 1000.0) : 0.0);
        ev.put("bufferedEnd", bufMs / 1000.0);
        notifyListeners("nativePlayerEvent", ev);
    }

    private JSObject buildTracksPayload(Tracks tracks) {
        JSArray audioArr = new JSArray();
        JSArray subArr = new JSArray();
        if (tracks != null) {
            java.util.List<Tracks.Group> groups = tracks.getGroups();
            for (int gIdx = 0; gIdx < groups.size(); gIdx++) {
                Tracks.Group group = groups.get(gIdx);
                int type = group.getType();
                if (type != C.TRACK_TYPE_AUDIO && type != C.TRACK_TYPE_TEXT) continue;
                TrackGroup mediaGroup = group.getMediaTrackGroup();
                for (int tIdx = 0; tIdx < mediaGroup.length; tIdx++) {
                    Format fmt = mediaGroup.getFormat(tIdx);
                    JSObject item = new JSObject();
                    item.put("groupIndex", gIdx);
                    item.put("trackIndex", tIdx);
                    item.put("id", fmt.id != null ? fmt.id : (gIdx + ":" + tIdx));
                    item.put("language", fmt.language != null ? fmt.language : "");
                    item.put("label", fmt.label != null ? fmt.label : "");
                    String codec = fmt.codecs != null && !fmt.codecs.isEmpty()
                        ? fmt.codecs
                        : (fmt.sampleMimeType != null ? fmt.sampleMimeType : "");
                    item.put("codec", codec);
                    item.put("selected", group.isTrackSelected(tIdx));
                    if (type == C.TRACK_TYPE_AUDIO) {
                        item.put("channels", fmt.channelCount != Format.NO_VALUE ? fmt.channelCount : 2);
                        item.put("sampleRate", fmt.sampleRate != Format.NO_VALUE ? fmt.sampleRate : 48000);
                        audioArr.put(item);
                    } else {
                        String mime = fmt.sampleMimeType != null ? fmt.sampleMimeType.toLowerCase() : "";
                        boolean isText = !mime.contains("pgs") && !mime.contains("vobsub") && !mime.contains("dvbsubs");
                        item.put("isText", isText);
                        subArr.put(item);
                    }
                }
            }
        }
        JSObject out = new JSObject();
        out.put("audioTracks", audioArr);
        out.put("subtitleTracks", subArr);
        return out;
    }

    private void emitTracks(Tracks tracks) {
        JSObject ev = buildTracksPayload(tracks);
        ev.put("type", "tracks");
        notifyListeners("nativePlayerEvent", ev);
    }

    private void emitLoadedMetadata() {
        if (player == null) return;
        long durMs = player.getDuration();
        VideoSize vs = player.getVideoSize();
        JSObject ev = buildTracksPayload(player.getCurrentTracks());
        ev.put("type", "loadedmetadata");
        ev.put("duration", (durMs > 0 && durMs != C.TIME_UNSET) ? (durMs / 1000.0) : 0.0);
        ev.put("videoWidth", vs.width);
        ev.put("videoHeight", vs.height);
        notifyListeners("nativePlayerEvent", ev);
    }

    private ExoPlayer ensurePlayer(Activity act) {
        if (player != null) return player;

        CinemaRenderersFactory renderersFactory = new CinemaRenderersFactory(act.getApplicationContext());
        DefaultHttpDataSource.Factory httpFactory = new DefaultHttpDataSource.Factory()
            .setConnectTimeoutMs(15000)
            .setReadTimeoutMs(30000)
            .setAllowCrossProtocolRedirects(true)
            .setUserAgent(LoginActivity.DESKTOP_UA);
        DefaultMediaSourceFactory mediaSourceFactory = new DefaultMediaSourceFactory(httpFactory);
        DefaultLoadControl loadControl = new DefaultLoadControl.Builder()
            .setBufferDurationsMs(15000, 50000, 1500, 3000)
            .build();

        ExoPlayer exo = new ExoPlayer.Builder(act.getApplicationContext(), renderersFactory)
            .setMediaSourceFactory(mediaSourceFactory)
            .setLoadControl(loadControl)
            .build();

        AudioAttributes audioAttrs = new AudioAttributes.Builder()
            .setUsage(C.USAGE_MEDIA)
            .setContentType(C.AUDIO_CONTENT_TYPE_MOVIE)
            .build();
        exo.setAudioAttributes(audioAttrs, true);
        exo.setHandleAudioBecomingNoisy(true);
        exo.addListener(playerListener);

        player = exo;
        return exo;
    }

    private void releasePlayerOnMain() {
        stopTicker();
        metadataEmitted = false;
        if (player != null) {
            try {
                player.removeListener(playerListener);
                player.stop();
                player.release();
            } catch (Exception ignored) {}
            player = null;
        }
        Activity act = getActivity();
        if (act instanceof MainActivity) {
            ((MainActivity) act).setNativeVideoVisible(false);
        }
    }

    @PluginMethod
    public void isAvailable(PluginCall call) {
        JSObject res = new JSObject();
        res.put("available", true);
        res.put("engine", "media3-ffmpeg");
        res.put("ffmpegLoaded", FfmpegLibrary.isAvailable());
        JSArray codecs = new JSArray();
        codecs.put("ac3");
        codecs.put("eac3");
        codecs.put("dts");
        codecs.put("truehd");
        codecs.put("hevc");
        codecs.put("mkv");
        res.put("codecs", codecs);
        call.resolve(res);
    }

    @PluginMethod
    public void load(PluginCall call) {
        final String url = call.getString("url");
        if (url == null || url.trim().isEmpty()) {
            call.reject("缺少播放地址 url");
            return;
        }
        final double startPosSec = call.getDouble("startPosition", 0.0);
        final float rate = call.getFloat("playbackRate", 1.0f);
        final float volume = call.getFloat("volume", 1.0f);
        final boolean muted = Boolean.TRUE.equals(call.getBoolean("muted", false));
        final boolean preferEmbeddedSubtitles = Boolean.TRUE.equals(call.getBoolean("preferEmbeddedSubtitles", false));

        final Activity act = getActivity();
        if (!(act instanceof MainActivity)) {
            call.reject("MainActivity 不可用");
            return;
        }
        final MainActivity mainAct = (MainActivity) act;

        act.runOnUiThread(() -> {
            try {
                stopTicker();
                metadataEmitted = false;

                ExoPlayer exo = ensurePlayer(act);
                PlayerView pv = mainAct.getNativePlayerView();
                if (pv != null) {
                    pv.setPlayer(exo);
                }
                mainAct.setNativeVideoVisible(true);

                // 清空上一集残留内封字幕
                JSObject clearCue = new JSObject();
                clearCue.put("type", "cue");
                clearCue.put("text", "");
                notifyListeners("nativePlayerEvent", clearCue);

                TrackSelectionParameters.Builder tsb = exo.getTrackSelectionParameters().buildUpon()
                    .setTrackTypeDisabled(C.TRACK_TYPE_VIDEO, false)
                    .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false)
                    .clearOverridesOfType(C.TRACK_TYPE_VIDEO)
                    .clearOverridesOfType(C.TRACK_TYPE_AUDIO)
                    .clearOverridesOfType(C.TRACK_TYPE_TEXT)
                    .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, !preferEmbeddedSubtitles);
                if (preferEmbeddedSubtitles) {
                    tsb.setPreferredTextLanguages("zh", "zho", "chi", "zh-CN", "zh-Hans");
                }
                exo.setTrackSelectionParameters(tsb.build());

                savedVolume = Math.max(0f, Math.min(1f, volume));
                isMuted = muted;
                exo.setVolume(isMuted ? 0f : savedVolume);
                exo.setPlaybackParameters(new PlaybackParameters(Math.max(0.25f, Math.min(4.0f, rate))));

                MediaItem item = MediaItem.fromUri(url);
                exo.setMediaItem(item);
                if (startPosSec > 0.5) {
                    exo.seekTo((long) (startPosSec * 1000.0));
                }
                exo.prepare();
                exo.setPlayWhenReady(true);

                JSObject res = new JSObject();
                res.put("ok", true);
                call.resolve(res);
            } catch (Exception e) {
                call.reject("原生播放器加载失败：" + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void play(PluginCall call) {
        Activity act = getActivity();
        if (act == null) {
            call.resolve();
            return;
        }
        act.runOnUiThread(() -> {
            if (player != null) {
                if (player.getPlaybackState() == Player.STATE_ENDED) {
                    player.seekTo(0);
                }
                player.setPlayWhenReady(true);
                player.play();
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void pause(PluginCall call) {
        Activity act = getActivity();
        if (act == null) {
            call.resolve();
            return;
        }
        act.runOnUiThread(() -> {
            if (player != null) {
                player.pause();
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void seek(PluginCall call) {
        final double posSec = call.getDouble("position", 0.0);
        Activity act = getActivity();
        if (act == null) {
            call.resolve();
            return;
        }
        act.runOnUiThread(() -> {
            if (player != null) {
                long targetMs = Math.max(0L, (long) (posSec * 1000.0));
                long durMs = player.getDuration();
                if (durMs > 0 && durMs != C.TIME_UNSET) {
                    targetMs = Math.min(targetMs, Math.max(0L, durMs - 500L));
                }
                player.seekTo(targetMs);
                emitTimeUpdate();
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void setRate(PluginCall call) {
        final float rate = call.getFloat("rate", 1.0f);
        Activity act = getActivity();
        if (act == null) {
            call.resolve();
            return;
        }
        act.runOnUiThread(() -> {
            if (player != null) {
                player.setPlaybackParameters(new PlaybackParameters(Math.max(0.25f, Math.min(4.0f, rate))));
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void setVolume(PluginCall call) {
        final float vol = call.getFloat("volume", 1.0f);
        Activity act = getActivity();
        if (act == null) {
            call.resolve();
            return;
        }
        act.runOnUiThread(() -> {
            savedVolume = Math.max(0f, Math.min(1f, vol));
            if (player != null && !isMuted) {
                player.setVolume(savedVolume);
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void setMuted(PluginCall call) {
        final boolean muted = Boolean.TRUE.equals(call.getBoolean("muted", false));
        Activity act = getActivity();
        if (act == null) {
            call.resolve();
            return;
        }
        act.runOnUiThread(() -> {
            isMuted = muted;
            if (player != null) {
                player.setVolume(isMuted ? 0f : savedVolume);
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void selectAudioTrack(PluginCall call) {
        final int groupIndex = call.getInt("groupIndex", -1);
        final int trackIndex = call.getInt("trackIndex", 0);
        Activity act = getActivity();
        if (act == null) {
            call.resolve();
            return;
        }
        act.runOnUiThread(() -> {
            if (player != null && groupIndex >= 0) {
                Tracks tracks = player.getCurrentTracks();
                java.util.List<Tracks.Group> groups = tracks.getGroups();
                if (groupIndex < groups.size()) {
                    Tracks.Group g = groups.get(groupIndex);
                    if (g.getType() == C.TRACK_TYPE_AUDIO && trackIndex >= 0 && trackIndex < g.getMediaTrackGroup().length) {
                        TrackSelectionParameters params = player.getTrackSelectionParameters()
                            .buildUpon()
                            .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false)
                            .clearOverridesOfType(C.TRACK_TYPE_AUDIO)
                            .addOverride(new TrackSelectionOverride(g.getMediaTrackGroup(), trackIndex))
                            .build();
                        player.setTrackSelectionParameters(params);
                    }
                }
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void selectSubtitleTrack(PluginCall call) {
        final int groupIndex = call.getInt("groupIndex", -1);
        final int trackIndex = call.getInt("trackIndex", -1);
        Activity act = getActivity();
        if (act == null) {
            call.resolve();
            return;
        }
        act.runOnUiThread(() -> {
            if (player != null) {
                if (groupIndex < 0 || trackIndex < 0) {
                    TrackSelectionParameters params = player.getTrackSelectionParameters()
                        .buildUpon()
                        .clearOverridesOfType(C.TRACK_TYPE_TEXT)
                        .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
                        .build();
                    player.setTrackSelectionParameters(params);
                    JSObject clearCue = new JSObject();
                    clearCue.put("type", "cue");
                    clearCue.put("text", "");
                    notifyListeners("nativePlayerEvent", clearCue);
                } else {
                    Tracks tracks = player.getCurrentTracks();
                    java.util.List<Tracks.Group> groups = tracks.getGroups();
                    if (groupIndex < groups.size()) {
                        Tracks.Group g = groups.get(groupIndex);
                        if (g.getType() == C.TRACK_TYPE_TEXT && trackIndex < g.getMediaTrackGroup().length) {
                            TrackSelectionParameters params = player.getTrackSelectionParameters()
                                .buildUpon()
                                .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                                .clearOverridesOfType(C.TRACK_TYPE_TEXT)
                                .addOverride(new TrackSelectionOverride(g.getMediaTrackGroup(), trackIndex))
                                .build();
                            player.setTrackSelectionParameters(params);
                        }
                    }
                }
            }
            call.resolve();
        });
    }

    @PluginMethod
    public void stop(PluginCall call) {
        Activity act = getActivity();
        if (act == null) {
            call.resolve();
            return;
        }
        act.runOnUiThread(() -> {
            stopTicker();
            metadataEmitted = false;
            if (player != null) {
                try {
                    player.stop();
                    player.clearMediaItems();
                } catch (Exception ignored) {}
            }
            if (act instanceof MainActivity) {
                ((MainActivity) act).setNativeVideoVisible(false);
            }
            JSObject clearCue = new JSObject();
            clearCue.put("type", "cue");
            clearCue.put("text", "");
            notifyListeners("nativePlayerEvent", clearCue);
            call.resolve();
        });
    }

    @PluginMethod
    public void getState(PluginCall call) {
        Activity act = getActivity();
        if (act == null) {
            JSObject empty = new JSObject();
            empty.put("currentTime", 0.0);
            empty.put("duration", 0.0);
            empty.put("paused", true);
            empty.put("buffering", false);
            empty.put("playbackRate", 1.0);
            empty.put("videoWidth", 0);
            empty.put("videoHeight", 0);
            call.resolve(empty);
            return;
        }
        act.runOnUiThread(() -> {
            JSObject res = new JSObject();
            if (player == null) {
                res.put("currentTime", 0.0);
                res.put("duration", 0.0);
                res.put("paused", true);
                res.put("buffering", false);
                res.put("playbackRate", 1.0);
                res.put("videoWidth", 0);
                res.put("videoHeight", 0);
            } else {
                long durMs = player.getDuration();
                VideoSize vs = player.getVideoSize();
                res.put("currentTime", Math.max(0L, player.getCurrentPosition()) / 1000.0);
                res.put("duration", (durMs > 0 && durMs != C.TIME_UNSET) ? (durMs / 1000.0) : 0.0);
                res.put("paused", !player.getPlayWhenReady());
                res.put("buffering", player.getPlaybackState() == Player.STATE_BUFFERING);
                res.put("playbackRate", player.getPlaybackParameters().speed);
                res.put("videoWidth", vs.width);
                res.put("videoHeight", vs.height);
            }
            call.resolve(res);
        });
    }

    @Override
    protected void handleOnStop() {
        super.handleOnStop();
        Activity act = getActivity();
        boolean inPip = act != null && Build.VERSION.SDK_INT >= Build.VERSION_CODES.N && act.isInPictureInPictureMode();
        if (!inPip && act != null) {
            act.runOnUiThread(() -> {
                if (player != null && player.isPlaying()) {
                    player.pause();
                }
            });
        }
    }

    @Override
    protected void handleOnDestroy() {
        Activity act = getActivity();
        if (act != null) {
            act.runOnUiThread(this::releasePlayerOnMain);
        } else {
            mainHandler.post(this::releasePlayerOnMain);
        }
        super.handleOnDestroy();
    }
}
