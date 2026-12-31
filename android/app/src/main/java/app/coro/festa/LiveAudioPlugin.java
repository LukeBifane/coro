package app.coro.festa;

import android.Manifest;
import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.media.projection.MediaProjectionConfig;
import android.media.projection.MediaProjectionManager;
import android.os.Build;
import android.util.Base64;
import androidx.activity.result.ActivityResult;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/** Porta nella pagina l'audio riprodotto da un'altra app (Spotify, YouTube Music…). */
@CapacitorPlugin(
    name = "LiveAudio",
    permissions = { @Permission(alias = "audio", strings = { Manifest.permission.RECORD_AUDIO }) }
)
public class LiveAudioPlugin extends Plugin implements LiveAudioService.Listener {

    // Le stesse app vanno elencate in <queries> nel manifest.
    private static final String[][] APPS = {
        { "com.spotify.music", "Spotify" },
        { "com.google.android.apps.youtube.music", "YouTube Music" },
        { "com.google.android.youtube", "YouTube" },
        { "deezer.android.app", "Deezer" },
        { "com.amazon.mp3", "Amazon Music" },
        { "com.apple.android.music", "Apple Music" },
        { "com.aspiro.tidal", "TIDAL" },
        { "org.videolan.vlc", "VLC" }
    };

    @PluginMethod
    public void apps(PluginCall call) {
        PackageManager pm = getContext().getPackageManager();
        JSArray list = new JSArray();
        for (String[] a : APPS) {
            if (pm.getLaunchIntentForPackage(a[0]) == null) continue;
            JSObject o = new JSObject();
            o.put("id", a[0]);
            o.put("name", a[1]);
            list.put(o);
        }
        JSObject res = new JSObject();
        res.put("supported", Build.VERSION.SDK_INT >= 29);
        res.put("apps", list);
        call.resolve(res);
    }

    @PluginMethod
    public void openApp(PluginCall call) {
        String id = call.getString("id", "");
        for (String[] a : APPS) {
            if (!a[0].equals(id)) continue;
            Intent i = getContext().getPackageManager().getLaunchIntentForPackage(id);
            if (i == null) break;
            getActivity().startActivity(i);
            call.resolve();
            return;
        }
        call.reject("missing");
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (Build.VERSION.SDK_INT < 29) {
            call.reject("old");
        } else if (getPermissionState("audio") != PermissionState.GRANTED) {
            requestPermissionForAlias("audio", call, "onPermission");
        } else {
            askCapture(call);
        }
    }

    @PermissionCallback
    private void onPermission(PluginCall call) {
        if (getPermissionState("audio") == PermissionState.GRANTED) askCapture(call);
        else call.reject("permission");
    }

    private void askCapture(PluginCall call) {
        MediaProjectionManager m = (MediaProjectionManager) getContext().getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        Intent i = Build.VERSION.SDK_INT >= 34
            ? m.createScreenCaptureIntent(MediaProjectionConfig.createConfigForDefaultDisplay())
            : m.createScreenCaptureIntent();
        startActivityForResult(call, i, "onCapture");
    }

    @ActivityCallback
    private void onCapture(PluginCall call, ActivityResult result) {
        if (call == null) return;
        if (result.getResultCode() != Activity.RESULT_OK || result.getData() == null) {
            call.reject("denied");
            return;
        }
        LiveAudioService.listener = this;
        Intent i = new Intent(getContext(), LiveAudioService.class);
        i.putExtra("code", result.getResultCode());
        i.putExtra("data", result.getData());
        ContextCompat.startForegroundService(getContext(), i);
        call.resolve();
    }

    // La pagina ha verificato la versione compressa: lag è il suo ritardo in campioni.
    // Con lag negativo si torna all'audio non compresso.
    @PluginMethod
    public void compress(PluginCall call) {
        LiveAudioService.lag = call.getInt("lag", -1);
        call.resolve();
    }

    @PluginMethod
    public void stop(PluginCall call) {
        getContext().stopService(new Intent(getContext(), LiveAudioService.class));
        call.resolve();
    }

    @Override
    public void onAudio(double n, double t0, byte[] pcm, int length) {
        JSObject o = new JSObject();
        o.put("n", n);
        o.put("t0", t0);
        o.put("d", Base64.encodeToString(pcm, 0, length, Base64.NO_WRAP));
        notifyListeners("audio", o);
    }

    @Override
    public void onPacket(long index, byte[] data) {
        JSObject o = new JSObject();
        o.put("i", index);
        o.put("d", Base64.encodeToString(data, Base64.NO_WRAP));
        notifyListeners("packet", o);
    }

    @Override
    public void onMuted(int count) {
        JSObject o = new JSObject();
        o.put("count", count);
        notifyListeners("muted", o);
    }

    @Override
    public void onStopped(String error) {
        JSObject o = new JSObject();
        o.put("error", error);
        notifyListeners("stopped", o);
    }

    @Override
    protected void handleOnDestroy() {
        LiveAudioService.listener = null;
        getContext().stopService(new Intent(getContext(), LiveAudioService.class));
    }
}
