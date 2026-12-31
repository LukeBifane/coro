package app.coro.festa;

import android.media.AudioManager;
import android.os.Build;
import android.os.Bundle;
import android.view.WindowManager;
import android.webkit.WebView;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        registerPlugin(LiveAudioPlugin.class);
        registerPlugin(LanPlugin.class);
        super.onCreate(savedInstanceState);
        // Schermo acceso durante la festa: se si spegne, Android può fermare l'audio.
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        // I tasti del volume regolano sempre la musica.
        setVolumeControlStream(AudioManager.STREAM_MUSIC);
        // Mentre il capo della festa sta in Spotify, Coro deve continuare a trasmettere.
        if (Build.VERSION.SDK_INT >= 26) {
            getBridge().getWebView().setRendererPriorityPolicy(WebView.RENDERER_PRIORITY_IMPORTANT, false);
        }
    }
}
