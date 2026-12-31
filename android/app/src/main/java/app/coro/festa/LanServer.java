package app.coro.festa;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.EOFException;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Collections;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Il telefono che crea la festa fa da server nel Wi-Fi: consegna la pagina a chi
 * non ha l'app, i brani, i comandi e la diretta. Non passa nulla da internet.
 * Non usa classi Android, così si può provare anche su un computer.
 */
class LanServer {

    static final int PORT = 8787;
    static volatile LanServer current;

    interface Host {
        InputStream asset(String path) throws IOException;
        File track(String id);
        void onOpen(int cid, String query);
        void onText(int cid, String text);
        void onClose(int cid);
    }

    private static final int MAX_CLIENTS = 16;
    private static final int LIVE_QUEUE = 600 * 1024; // circa 3 secondi di diretta
    private static final Pattern PING = Pattern.compile("^\\{\"t\":\"ping\",\"c\":(-?[0-9.eE+-]+)\\}$");
    private static final byte[] END = new byte[0];

    private final Host host;
    private final Map<Integer, Client> clients = new ConcurrentHashMap<>();
    private final AtomicInteger ids = new AtomicInteger();
    private ServerSocket server;
    private volatile String code;

    LanServer(Host host) {
        this.host = host;
    }

    /** Orologio della festa, in millisecondi. */
    static double now() {
        return System.nanoTime() / 1e6;
    }

    void start(int port) throws IOException {
        server = new ServerSocket();
        server.setReuseAddress(true);
        server.bind(new InetSocketAddress(port), 32);
        final ServerSocket s = server;
        thread("coro-server", () -> {
            while (!s.isClosed()) {
                try {
                    Socket c = s.accept();
                    thread("coro-cliente", () -> serve(c));
                } catch (IOException e) {
                    if (!s.isClosed()) sleep(100);
                }
            }
        });
        current = this;
    }

    void setCode(String code) {
        this.code = code;
    }

    void stop() {
        if (current == this) current = null;
        try { server.close(); } catch (IOException ignored) {}
        for (Client c : clients.values()) c.finish();
    }

    void send(int cid, String text) {
        Client c = clients.get(cid);
        if (c != null) c.put(frame(1, text.getBytes(StandardCharsets.UTF_8)), false);
    }

    void broadcast(String text) {
        byte[] f = frame(1, text.getBytes(StandardCharsets.UTF_8));
        for (Client c : clients.values()) c.put(f, false);
    }

    /** Blocco di diretta: numero del primo campione, istante del campione 0, tipo (0 PCM, 1 Opus), dati. */
    void live(double n, double t0, int type, byte[] data, int length) {
        if (clients.isEmpty()) return;
        ByteBuffer b = ByteBuffer.allocate(20 + length).order(ByteOrder.LITTLE_ENDIAN);
        b.putDouble(n).putDouble(t0).putInt(type).put(data, 0, length);
        byte[] f = frame(2, b.array());
        for (Client c : clients.values()) c.put(f, true);
    }

    void kick(int cid) {
        Client c = clients.get(cid);
        if (c != null) c.finish();
    }

    // --- HTTP ---

    private void serve(Socket socket) {
        try (Socket s = socket) {
            s.setTcpNoDelay(true);
            s.setSoTimeout(90000); // a schermo spento i telefoni si fanno sentire di rado
            DataInputStream in = new DataInputStream(new BufferedInputStream(s.getInputStream()));
            OutputStream out = new BufferedOutputStream(s.getOutputStream(), 32 * 1024);
            String[] req = line(in).split(" ");
            Map<String, String> headers = new HashMap<>();
            for (int i = 0; i < 100; i++) {
                String l = line(in);
                if (l.isEmpty()) break;
                int k = l.indexOf(':');
                if (k > 0) headers.put(l.substring(0, k).trim().toLowerCase(), l.substring(k + 1).trim());
            }
            if (req.length < 2 || !(req[0].equals("GET") || req[0].equals("HEAD"))) {
                reply(out, "405 Method Not Allowed", "text/plain", 0, null);
                return;
            }
            String path = req[1], query = "";
            int q = path.indexOf('?');
            if (q >= 0) { query = path.substring(q + 1); path = path.substring(0, q); }

            String key = headers.get("sec-websocket-key");
            if (path.equals("/ws") && key != null) webSocket(s, in, out, query, key);
            else if (path.startsWith("/f/")) track(out, path.substring(3));
            else page(out, path.equals("/") ? "/index.html" : path);
        } catch (Exception ignored) {
            // Il telefono si è scollegato: capita, non c'è nulla da fare.
        }
    }

    private void page(OutputStream out, String path) throws IOException {
        InputStream in = null;
        if (path.matches("/[A-Za-z0-9_./-]+") && !path.contains("..")) {
            try { in = host.asset(path.substring(1)); } catch (IOException ignored) {}
        }
        if (in == null) {
            reply(out, "404 Not Found", "text/plain", 0, null);
            return;
        }
        ByteArrayOutputStream all = new ByteArrayOutputStream();
        try (InputStream i = in) { copy(i, all); }
        reply(out, "200 OK", mime(path), all.size(), new java.io.ByteArrayInputStream(all.toByteArray()));
    }

    private void track(OutputStream out, String id) throws IOException {
        File f = id.matches("[a-f0-9]{8,32}") ? host.track(id) : null;
        if (f == null || !f.isFile()) {
            reply(out, "404 Not Found", "text/plain", 0, null);
            return;
        }
        try (InputStream in = new FileInputStream(f)) {
            reply(out, "200 OK", "application/octet-stream", f.length(), in);
        }
    }

    private static void reply(OutputStream out, String status, String type, long length, InputStream body) throws IOException {
        out.write(("HTTP/1.1 " + status + "\r\nContent-Type: " + type + "\r\nContent-Length: " + length
            + "\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n")
            .getBytes(StandardCharsets.US_ASCII));
        if (body != null) copy(body, out);
        out.flush();
    }

    private static String mime(String p) {
        if (p.endsWith(".html")) return "text/html; charset=utf-8";
        if (p.endsWith(".js")) return "text/javascript; charset=utf-8";
        if (p.endsWith(".css")) return "text/css; charset=utf-8";
        if (p.endsWith(".png")) return "image/png";
        if (p.endsWith(".woff2")) return "font/woff2";
        if (p.endsWith(".webmanifest")) return "application/manifest+json";
        return "application/octet-stream";
    }

    // --- WebSocket ---

    private void webSocket(Socket s, DataInputStream in, OutputStream out, String query, String key) throws Exception {
        String given = null;
        for (String p : query.split("&")) if (p.startsWith("code=")) given = p.substring(5);
        if (code == null || !code.equals(given) || clients.size() >= MAX_CLIENTS) {
            reply(out, "403 Forbidden", "text/plain", 0, null);
            return;
        }
        byte[] sha = MessageDigest.getInstance("SHA-1")
            .digest((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").getBytes(StandardCharsets.US_ASCII));
        out.write(("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: "
            + base64(sha) + "\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
        out.flush();

        Client c = new Client(ids.incrementAndGet(), s, out);
        clients.put(c.id, c);
        thread("coro-invio", c::write);
        host.onOpen(c.id, query);
        try {
            read(c, in);
        } finally {
            clients.remove(c.id);
            c.finish();
            host.onClose(c.id);
        }
    }

    private void read(Client c, DataInputStream in) throws IOException {
        ByteArrayOutputStream whole = new ByteArrayOutputStream();
        for (;;) {
            int a = in.readUnsignedByte(), b = in.readUnsignedByte(), op = a & 15;
            long len = b & 127;
            if (len == 126) len = in.readUnsignedShort();
            else if (len == 127) len = in.readLong();
            if ((b & 128) == 0 || len < 0 || len + whole.size() > 64 * 1024) return;
            byte[] mask = new byte[4], data = new byte[(int) len];
            in.readFully(mask);
            in.readFully(data);
            for (int i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
            if (op == 8) return;
            if (op == 9) { c.put(frame(10, data), false); continue; }
            if (op == 10) continue;
            whole.write(data);
            if ((a & 128) == 0) continue;
            String text = new String(whole.toByteArray(), StandardCharsets.UTF_8);
            whole.reset();
            Matcher m = PING.matcher(text);
            // Rispondo qui, senza passare dalla pagina: l'orologio resta preciso
            // anche mentre chi ha creato la festa sta usando un'altra app.
            if (m.matches()) c.put(frame(1, ("{\"t\":\"pong\",\"c\":" + m.group(1) + ",\"h\":" + now() + "}").getBytes(StandardCharsets.US_ASCII)), false);
            else host.onText(c.id, text);
        }
    }

    private static byte[] frame(int op, byte[] d) {
        int n = d.length, h = n < 126 ? 2 : n < 65536 ? 4 : 10;
        ByteBuffer b = ByteBuffer.allocate(h + n);
        b.put((byte) (128 | op));
        if (h == 2) b.put((byte) n);
        else if (h == 4) b.put((byte) 126).putShort((short) n);
        else b.put((byte) 127).putLong(n);
        return b.put(d).array();
    }

    private static class Client {
        final int id;
        private final Socket socket;
        private final OutputStream out;
        private final LinkedBlockingQueue<byte[]> queue = new LinkedBlockingQueue<>();
        private final AtomicInteger bytes = new AtomicInteger();

        Client(int id, Socket socket, OutputStream out) {
            this.id = id;
            this.socket = socket;
            this.out = out;
        }

        // Se un telefono resta indietro salto dei blocchi di diretta: meglio un
        // buco che un ritardo sempre più lungo.
        void put(byte[] f, boolean droppable) {
            if (droppable && bytes.get() > LIVE_QUEUE) return;
            bytes.addAndGet(f.length);
            queue.add(f);
        }

        void write() {
            try {
                for (;;) {
                    byte[] f = queue.take();
                    if (f == END) break;
                    out.write(f);
                    bytes.addAndGet(-f.length);
                    if (queue.isEmpty()) out.flush();
                }
                out.flush();
            } catch (IOException | InterruptedException ignored) {}
            try { socket.close(); } catch (IOException ignored) {}
        }

        void finish() {
            queue.add(END);
        }
    }

    // --- Utilità ---

    /** Indirizzo di questo telefono nel Wi-Fi o nel proprio hotspot, o null. */
    static String localIp() {
        String best = null;
        int score = -1;
        try {
            for (NetworkInterface n : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!n.isUp() || n.isLoopback()) continue;
                String name = n.getName().toLowerCase();
                if (name.matches("(rmnet|ccmni|pdp|tun|ppp|dummy|v4-|clat|p2p).*")) continue;
                // Con l'hotspot acceso gli altri sono lì: viene prima del Wi-Fi.
                int s = name.matches("(ap|swlan|softap|wlan[1-9]).*") ? 3 : name.startsWith("wlan") ? 2 : 1;
                for (InetAddress a : Collections.list(n.getInetAddresses())) {
                    if (a instanceof Inet4Address && a.isSiteLocalAddress() && s > score) {
                        best = a.getHostAddress();
                        score = s;
                    }
                }
            }
        } catch (IOException ignored) {}
        return best;
    }

    private static String line(InputStream in) throws IOException {
        StringBuilder s = new StringBuilder();
        for (int c; (c = in.read()) != '\n'; ) {
            if (c < 0) throw new EOFException();
            if (s.length() > 8192) throw new IOException("riga troppo lunga");
            if (c != '\r') s.append((char) c);
        }
        return s.toString();
    }

    private static void copy(InputStream in, OutputStream out) throws IOException {
        byte[] b = new byte[32 * 1024];
        for (int n; (n = in.read(b)) > 0; ) out.write(b, 0, n);
    }

    // java.util.Base64 manca prima di Android 8.
    private static String base64(byte[] d) {
        String abc = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        StringBuilder s = new StringBuilder();
        for (int i = 0; i < d.length; i += 3) {
            int v = (d[i] & 255) << 16 | (i + 1 < d.length ? (d[i + 1] & 255) << 8 : 0) | (i + 2 < d.length ? d[i + 2] & 255 : 0);
            s.append(abc.charAt(v >> 18)).append(abc.charAt(v >> 12 & 63));
            s.append(i + 1 < d.length ? abc.charAt(v >> 6 & 63) : '=').append(i + 2 < d.length ? abc.charAt(v & 63) : '=');
        }
        return s.toString();
    }

    private static void thread(String name, Runnable r) {
        Thread t = new Thread(r, name);
        t.setDaemon(true);
        t.start();
    }

    private static void sleep(long ms) {
        try { Thread.sleep(ms); } catch (InterruptedException ignored) {}
    }
}
