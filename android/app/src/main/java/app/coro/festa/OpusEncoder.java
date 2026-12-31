package app.coro.festa;

import android.media.MediaCodec;
import android.media.MediaFormat;
import java.nio.ByteBuffer;

/** Comprime la diretta: circa un decimo dei dati, quindi molti meno vuoti sul Wi-Fi. */
class OpusEncoder {

    static final int FRAME = 960; // 20 ms a 48 kHz

    interface Out { void packet(long index, byte[] data); }

    private final MediaCodec codec;
    private final MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
    private final Out out;

    OpusEncoder(Out out) throws Exception {
        this.out = out;
        MediaFormat f = MediaFormat.createAudioFormat(MediaFormat.MIMETYPE_AUDIO_OPUS, 48000, 2);
        f.setInteger(MediaFormat.KEY_BIT_RATE, 160000);
        f.setInteger(MediaFormat.KEY_MAX_INPUT_SIZE, FRAME * 4);
        codec = MediaCodec.createEncoderByType(MediaFormat.MIMETYPE_AUDIO_OPUS);
        try {
            codec.configure(f, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
            codec.start();
        } catch (Exception e) {
            codec.release();
            throw e;
        }
    }

    void feed(long index, byte[] pcm, int offset) {
        int i = codec.dequeueInputBuffer(8000);
        if (i >= 0) {
            ByteBuffer b = codec.getInputBuffer(i);
            b.clear();
            b.put(pcm, offset, FRAME * 4);
            codec.queueInputBuffer(i, 0, FRAME * 4, index * 20000, 0);
        }
        for (int o; (o = codec.dequeueOutputBuffer(info, 0)) != MediaCodec.INFO_TRY_AGAIN_LATER; ) {
            if (o < 0) continue;
            if (info.size > 0 && (info.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0) {
                byte[] d = new byte[info.size];
                ByteBuffer b = codec.getOutputBuffer(o);
                b.position(info.offset);
                b.get(d);
                out.packet(Math.round(info.presentationTimeUs / 20000.0), d);
            }
            codec.releaseOutputBuffer(o, false);
        }
    }

    void close() {
        try { codec.stop(); } catch (RuntimeException ignored) {}
        codec.release();
    }
}
