package app.coro.festa;

import android.annotation.SuppressLint;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.media.AudioAttributes;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioPlaybackCaptureConfiguration;
import android.media.AudioRecord;
import android.media.projection.MediaProjection;
import android.media.projection.MediaProjectionManager;
import android.net.wifi.WifiManager;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import androidx.annotation.RequiresApi;
import androidx.core.app.NotificationCompat;

/** Tiene viva la cattura anche mentre Coro è in secondo piano. */
@RequiresApi(29)
public class LiveAudioService extends Service {

    interface Listener {
        void onAudio(byte[] pcm, int length);
        void onStopped(String error);
    }

    static volatile Listener listener;

    private static final int RATE = 48000;
    private static final int CHUNK = RATE / 25 * 4; // 40 ms, stereo a 16 bit
    private static final String CHANNEL = "diretta";
    private static final String STOP = "app.coro.festa.STOP";

    private MediaProjection projection;
    private AudioRecord record;
    private volatile boolean running;
    private PowerManager.WakeLock wake;
    private WifiManager.WifiLock wifi;
    private int savedVolume = -1;
    private String error;

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || STOP.equals(intent.getAction())) {
            stopSelf();
            return START_NOT_STICKY;
        }
        if (running) return START_NOT_STICKY;
        try {
            startForeground(1, notification(), ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION);
            begin(intent);
        } catch (Exception e) {
            error = "start";
            stopSelf();
        }
        return START_NOT_STICKY;
    }

    @SuppressLint("MissingPermission") // concesso prima di arrivare qui
    @SuppressWarnings("deprecation")
    private void begin(Intent intent) {
        MediaProjectionManager m = (MediaProjectionManager) getSystemService(Context.MEDIA_PROJECTION_SERVICE);
        Intent data = intent.getParcelableExtra("data");
        projection = m.getMediaProjection(intent.getIntExtra("code", 0), data);
        projection.registerCallback(
            new MediaProjection.Callback() {
                @Override
                public void onStop() {
                    stopSelf();
                }
            },
            new Handler(Looper.getMainLooper())
        );

        AudioPlaybackCaptureConfiguration config = new AudioPlaybackCaptureConfiguration.Builder(projection)
            .addMatchingUsage(AudioAttributes.USAGE_MEDIA)
            .addMatchingUsage(AudioAttributes.USAGE_GAME)
            .addMatchingUsage(AudioAttributes.USAGE_UNKNOWN)
            .excludeUid(getApplicationInfo().uid)
            .build();
        record = new AudioRecord.Builder()
            .setAudioFormat(
                new AudioFormat.Builder()
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setSampleRate(RATE)
                    .setChannelMask(AudioFormat.CHANNEL_IN_STEREO)
                    .build()
            )
            .setBufferSizeInBytes(CHUNK * 8)
            .setAudioPlaybackCaptureConfig(config)
            .build();
        record.startRecording();
        running = true;

        // Se lo schermo si blocca, le versioni recenti di Android chiudono la cattura.
        PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
        wake = pm.newWakeLock(PowerManager.SCREEN_DIM_WAKE_LOCK, "coro:diretta");
        wake.acquire(8 * 60 * 60 * 1000L);
        WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
        wifi = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "coro:diretta");
        wifi.acquire();

        // Questo telefono suonerebbe in anticipo sulle casse: lo abbasso al minimo.
        // Non a zero, perché alcune app si mettono in pausa quando il volume è a zero.
        AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
        savedVolume = am.getStreamVolume(AudioManager.STREAM_MUSIC);
        am.setStreamVolume(AudioManager.STREAM_MUSIC, Math.min(1, savedVolume), 0);

        final AudioRecord rec = record;
        new Thread(() -> read(rec), "coro-diretta").start();
    }

    private void read(AudioRecord rec) {
        android.os.Process.setThreadPriority(android.os.Process.THREAD_PRIORITY_AUDIO);
        byte[] buf = new byte[CHUNK];
        while (running) {
            int n = 0;
            while (running && n < CHUNK) {
                int r = rec.read(buf, n, CHUNK - n);
                if (r < 0) {
                    if (running) error = "read";
                    running = false;
                    stopSelf();
                    break;
                }
                n += r;
            }
            Listener l = listener;
            if (running && l != null) l.onAudio(buf, n);
        }
        rec.release();
    }

    private Notification notification() {
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        nm.createNotificationChannel(new NotificationChannel(CHANNEL, "Diretta", NotificationManager.IMPORTANCE_LOW));
        PendingIntent open = PendingIntent.getActivity(
            this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(
            this, 1, new Intent(this, LiveAudioService.class).setAction(STOP), PendingIntent.FLAG_IMMUTABLE);
        return new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_coro)
            .setContentTitle("Coro è in diretta")
            .setContentText("La musica di questo telefono va a tutte le casse")
            .setContentIntent(open)
            .setOngoing(true)
            .addAction(0, "Ferma", stop)
            .build();
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        stopSelf();
    }

    @Override
    public void onDestroy() {
        boolean released = running;
        running = false;
        if (record != null && released) {
            try { record.stop(); } catch (IllegalStateException ignored) {}
        }
        if (projection != null) projection.stop();
        if (wake != null && wake.isHeld()) wake.release();
        if (wifi != null && wifi.isHeld()) wifi.release();
        if (savedVolume >= 0) {
            AudioManager am = (AudioManager) getSystemService(Context.AUDIO_SERVICE);
            am.setStreamVolume(AudioManager.STREAM_MUSIC, savedVolume, 0);
        }
        Listener l = listener;
        if (l != null) l.onStopped(error);
        super.onDestroy();
    }
}
