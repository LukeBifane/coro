package app.coro.festa;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.media.audiofx.AudioEffect;
import android.media.audiofx.DynamicsProcessing;
import androidx.annotation.RequiresApi;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

/**
 * Le app di musica annunciano la propria sessione audio, per gli equalizzatori.
 * Durante la diretta ci applico un effetto che ne azzera l'uscita: così il
 * telefono del regista non suona in anticipo e può risuonare tutto a tempo.
 * La cattura prende l'audio prima degli effetti, quindi non ne risente.
 */
public class SessionMuter extends BroadcastReceiver {

    interface Listener { void onMuted(int count); }

    private static final Set<Integer> known = new HashSet<>();
    private static final Map<Integer, DynamicsProcessing> muted = new HashMap<>();
    private static Listener listener;

    @Override
    public void onReceive(Context context, Intent intent) {
        int id = intent.getIntExtra(AudioEffect.EXTRA_AUDIO_SESSION, -1);
        String pkg = intent.getStringExtra(AudioEffect.EXTRA_PACKAGE_NAME);
        if (id <= 0 || context.getPackageName().equals(pkg)) return;
        synchronized (known) {
            if (AudioEffect.ACTION_CLOSE_AUDIO_EFFECT_CONTROL_SESSION.equals(intent.getAction())) {
                known.remove(id);
            } else if (AudioEffect.ACTION_OPEN_AUDIO_EFFECT_CONTROL_SESSION.equals(intent.getAction())) {
                known.add(id);
                if (listener != null) mute(id);
            }
        }
    }

    @RequiresApi(29)
    static void begin(Listener l) {
        synchronized (known) {
            listener = l;
            for (int id : known) mute(id);
        }
    }

    static void end() {
        synchronized (known) {
            listener = null;
            for (DynamicsProcessing d : muted.values()) {
                try { d.release(); } catch (RuntimeException ignored) {}
            }
            muted.clear();
        }
    }

    private static void mute(int id) {
        if (muted.containsKey(id)) return;
        try {
            DynamicsProcessing d = new DynamicsProcessing(Integer.MAX_VALUE, id, null);
            d.setInputGainAllChannelsTo(-200f);
            d.setEnabled(true);
            muted.put(id, d);
            listener.onMuted(muted.size());
        } catch (RuntimeException ignored) {
            // Il telefono non lo permette: resta il volume al minimo.
        }
    }
}
