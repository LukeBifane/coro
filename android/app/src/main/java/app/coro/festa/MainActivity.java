package app.coro.festa;

import android.media.AudioManager;
import android.os.Bundle;
import android.view.WindowManager;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // Schermo acceso durante la festa: se si spegne, Android può fermare l'audio.
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
        // I tasti del volume regolano sempre la musica.
        setVolumeControlStream(AudioManager.STREAM_MUSIC);
    }
}
