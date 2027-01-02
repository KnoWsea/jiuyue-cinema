package com.jiuyue.cinema.tv;

import android.app.PendingIntent;
import android.app.PictureInPictureParams;
import android.app.RemoteAction;
import android.app.UiModeManager;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.PackageManager;
import android.content.res.Configuration;
import android.graphics.Color;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.Icon;
import android.os.Build;
import android.os.Bundle;
import android.util.Rational;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebView;
import androidx.annotation.OptIn;
import androidx.core.content.ContextCompat;
import androidx.lifecycle.Lifecycle;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.ui.AspectRatioFrameLayout;
import androidx.media3.ui.PlayerView;
import com.getcapacitor.BridgeActivity;
import java.util.Collections;

public class MainActivity extends BridgeActivity {
    private static final String ACTION_PIP_TOGGLE_PLAY = "com.jiuyue.cinema.action.PIP_TOGGLE_PLAY";
    private static final int REQ_PIP_TOGGLE = 4101;

    private volatile boolean pipAutoEnabled = false;
    private volatile boolean pipPlaying = false;
    private volatile int pipAspectW = 16;
    private volatile int pipAspectH = 9;
    private boolean pipReceiverRegistered = false;
    private PlayerView nativePlayerView = null;
    private volatile boolean nativeVideoVisible = false;

    private final BroadcastReceiver pipActionReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            if (intent == null || !ACTION_PIP_TOGGLE_PLAY.equals(intent.getAction())) return;
            if (getBridge() != null) {
                getBridge().triggerWindowJSEvent("jyc-pip-toggle-play");
            }
        }
    };

    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(ApkUpdaterPlugin.class);
        registerPlugin(Cloud189Plugin.class);
        registerPlugin(NativePlayerPlugin.class);
        super.onCreate(savedInstanceState);

        setupNativePlayerView();

        try {
            IntentFilter filter = new IntentFilter(ACTION_PIP_TOGGLE_PLAY);
            ContextCompat.registerReceiver(this, pipActionReceiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED);
            pipReceiverRegistered = true;
        } catch (Exception ignored) {}
    }

    @OptIn(markerClass = UnstableApi.class)
    private void setupNativePlayerView() {
        try {
            if (getBridge() == null) return;
            WebView webView = getBridge().getWebView();
            if (webView == null || !(webView.getParent() instanceof ViewGroup)) return;
            ViewGroup parent = (ViewGroup) webView.getParent();

            PlayerView pv = new PlayerView(this);
            pv.setUseController(false);
            pv.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_FIT);
            pv.setShutterBackgroundColor(Color.BLACK);
            pv.setBackgroundColor(Color.BLACK);
            pv.setKeepScreenOn(false);
            if (pv.getSubtitleView() != null) {
                pv.getSubtitleView().setVisibility(View.GONE);
            }
            pv.setVisibility(View.GONE);

            ViewGroup.LayoutParams lp = new ViewGroup.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.MATCH_PARENT
            );
            parent.addView(pv, 0, lp);
            nativePlayerView = pv;
        } catch (Exception ignored) {}
    }

    public PlayerView getNativePlayerView() {
        if (nativePlayerView == null) {
            setupNativePlayerView();
        }
        return nativePlayerView;
    }

    public void setNativeVideoVisible(boolean visible) {
        nativeVideoVisible = visible;
        runOnUiThread(() -> {
            try {
                PlayerView pv = getNativePlayerView();
                WebView webView = getBridge() != null ? getBridge().getWebView() : null;
                ViewGroup parent = (webView != null && webView.getParent() instanceof ViewGroup)
                    ? (ViewGroup) webView.getParent()
                    : null;

                if (visible) {
                    if (pv != null) {
                        pv.setVisibility(View.VISIBLE);
                    }
                    if (parent != null) {
                        parent.setBackgroundColor(Color.TRANSPARENT);
                    }
                    if (webView != null) {
                        webView.setBackgroundColor(Color.TRANSPARENT);
                    }
                    getWindow().setBackgroundDrawable(new ColorDrawable(Color.BLACK));
                } else {
                    if (pv != null) {
                        pv.setPlayer(null);
                        pv.setVisibility(View.GONE);
                    }
                    int appBg = Color.parseColor("#101A26");
                    if (webView != null) {
                        webView.setBackgroundColor(appBg);
                    }
                    if (parent != null) {
                        parent.setBackgroundColor(appBg);
                    }
                }
            } catch (Exception ignored) {}
        });
    }

    public boolean isNativeVideoVisible() {
        return nativeVideoVisible;
    }

    @Override
    public void onDestroy() {
        if (pipReceiverRegistered) {
            try {
                unregisterReceiver(pipActionReceiver);
            } catch (Exception ignored) {}
            pipReceiverRegistered = false;
        }
        super.onDestroy();
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        // 投影仪遥控器菜单键（KEYCODE_MENU = 82）：避免被安卓系统吞掉，直接透传给前端用于快捷清空搜索等操作
        if (event != null
            && event.getAction() == KeyEvent.ACTION_DOWN
            && event.getKeyCode() == KeyEvent.KEYCODE_MENU) {
            if (getBridge() != null) {
                getBridge().triggerWindowJSEvent("jyc-tv-menu-key");
                return true;
            }
        }
        return super.dispatchKeyEvent(event);
    }

    @Override
    public void onResume() {
        super.onResume();
        if (getBridge() != null) {
            getBridge().triggerWindowJSEvent("jyc-app-resume");
        }
    }

    public boolean supportsNativePip() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return false;
        if (isTvDevice()) return false;
        try {
            return getPackageManager().hasSystemFeature(PackageManager.FEATURE_PICTURE_IN_PICTURE);
        } catch (Exception e) {
            return false;
        }
    }

    private boolean isTvDevice() {
        try {
            if (getPackageName() != null && getPackageName().endsWith(".tvbox")) return true;
            UiModeManager ui = (UiModeManager) getSystemService(Context.UI_MODE_SERVICE);
            if (ui != null && ui.getCurrentModeType() == Configuration.UI_MODE_TYPE_TELEVISION) return true;
            return getPackageManager().hasSystemFeature(PackageManager.FEATURE_LEANBACK)
                && !getPackageManager().hasSystemFeature(PackageManager.FEATURE_TOUCHSCREEN);
        } catch (Exception ignored) {
            return false;
        }
    }

    private Rational clampAspectRatio(int w, int h) {
        if (w <= 0 || h <= 0) return new Rational(16, 9);
        double ratio = (double) w / (double) h;
        // Android PiP strictly requires aspect ratio within [0.418410, 2.39]
        if (ratio < 0.45) return new Rational(9, 20);
        if (ratio > 2.35) return new Rational(235, 100);
        int normW = Math.max(1, Math.min(1000, (int) Math.round(ratio * 100.0)));
        return new Rational(normW, 100);
    }

    private PictureInPictureParams buildPipParams() {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return null;
        PictureInPictureParams.Builder builder = new PictureInPictureParams.Builder()
            .setAspectRatio(clampAspectRatio(pipAspectW, pipAspectH));

        try {
            Intent intent = new Intent(ACTION_PIP_TOGGLE_PLAY).setPackage(getPackageName());
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                flags |= PendingIntent.FLAG_IMMUTABLE;
            }
            PendingIntent pi = PendingIntent.getBroadcast(this, REQ_PIP_TOGGLE, intent, flags);
            int iconRes = pipPlaying ? android.R.drawable.ic_media_pause : android.R.drawable.ic_media_play;
            String label = pipPlaying ? "暂停" : "播放";
            RemoteAction toggleAction = new RemoteAction(
                Icon.createWithResource(this, iconRes),
                label,
                label,
                pi
            );
            builder.setActions(Collections.singletonList(toggleAction));
        } catch (Exception ignored) {}

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            builder.setAutoEnterEnabled(pipAutoEnabled);
            builder.setSeamlessResizeEnabled(true);
        }
        return builder.build();
    }

    public void updatePipState(boolean autoEnabled, boolean playing, int aspectW, int aspectH) {
        pipAutoEnabled = autoEnabled && supportsNativePip();
        pipPlaying = playing;
        if (aspectW > 0 && aspectH > 0) {
            pipAspectW = aspectW;
            pipAspectH = aspectH;
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && supportsNativePip()) {
            try {
                PictureInPictureParams params = buildPipParams();
                if (params != null) {
                    setPictureInPictureParams(params);
                }
            } catch (Exception ignored) {}
        }
    }

    public boolean requestEnterPip(int aspectW, int aspectH) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O || !supportsNativePip()) {
            return false;
        }
        if (aspectW > 0 && aspectH > 0) {
            pipAspectW = aspectW;
            pipAspectH = aspectH;
        }
        if (isInPictureInPictureMode()) {
            return true;
        }
        try {
            PictureInPictureParams params = buildPipParams();
            if (params == null) return false;
            return enterPictureInPictureMode(params);
        } catch (Exception ignored) {
            return false;
        }
    }

    @Override
    protected void onUserLeaveHint() {
        super.onUserLeaveHint();
        // Android 8-11 以及部分定制 ROM 需在 onUserLeaveHint 主动触发画中画；
        // Android 12+ 若已通过 setAutoEnterEnabled 进入则 isInPictureInPictureMode() 为 true 不会重复进入
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
            && pipAutoEnabled
            && supportsNativePip()
            && !isInPictureInPictureMode()
            && !isFinishing()
            && !isDestroyed()) {
            try {
                PictureInPictureParams params = buildPipParams();
                if (params != null) {
                    enterPictureInPictureMode(params);
                }
            } catch (Exception ignored) {}
        }
    }

    @Override
    public void onPictureInPictureModeChanged(boolean isInPictureInPictureMode, Configuration newConfig) {
        super.onPictureInPictureModeChanged(isInPictureInPictureMode, newConfig);
        boolean closed = !isInPictureInPictureMode
            && getLifecycle().getCurrentState() == Lifecycle.State.CREATED;
        if (getBridge() != null) {
            String detail = "{\"active\":" + isInPictureInPictureMode
                + ",\"closed\":" + closed
                + ",\"mode\":\"android\"}";
            getBridge().triggerWindowJSEvent("jyc-pip-change", detail);
        }
    }
}
