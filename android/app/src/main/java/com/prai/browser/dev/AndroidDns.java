package com.prai.browser.dev;

import android.net.LocalServerSocket;
import android.net.LocalSocket;
import android.net.LocalSocketAddress;
import android.os.Process;

import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.net.InetAddress;
import java.net.UnknownHostException;
import java.util.UUID;

/** Adapts the phone's DNS resolver for the self-contained Linux renderer. */
final class AndroidDns {
    private static final int MAX_ADDRESSES = 16;
    private static final int MAX_HOST_BYTES = 253;
    private final String name = "prai-browser-dns-" + UUID.randomUUID();
    private final LocalServerSocket server;
    private volatile boolean closed;

    AndroidDns() throws IOException {
        server = new LocalServerSocket(name);
        new Thread(new Runnable() {
            @Override public void run() {
                serve();
            }
        }, "PrAI DNS").start();
    }

    void configure(ProcessBuilder builder) {
        builder.environment().put("KB_ANDROID_DNS", name);
    }

    private void serve() {
        while (!closed) {
            LocalSocket client;
            try {
                client = server.accept();
            } catch (IOException e) {
                break;
            }

            try {
                if (!closed && client.getPeerCredentials().getUid() == Process.myUid()) {
                    resolve(client);
                }
            } catch (IOException ignored) {
                // The renderer may cancel a lookup or close its end of the connection.
            } finally {
                closeClient(client);
            }
        }
    }

    private void resolve(LocalSocket client) throws IOException {
        client.setSoTimeout(3000);
        DataInputStream request = new DataInputStream(client.getInputStream());
        int length = request.readUnsignedShort();
        if (length == 0 || length > MAX_HOST_BYTES) return;
        byte[] host = new byte[length];
        request.readFully(host);

        InetAddress[] addresses;
        try {
            addresses = InetAddress.getAllByName(new String(host, "US-ASCII"));
        } catch (UnknownHostException e) {
            addresses = new InetAddress[0];
        }
        DataOutputStream response = new DataOutputStream(client.getOutputStream());
        int count = Math.min(MAX_ADDRESSES, addresses.length);
        response.writeByte(count);
        for (int index = 0; index < count; index++) {
            byte[] address = addresses[index].getAddress();
            response.writeByte(address.length);
            response.write(address);
        }
        response.flush();
    }

    void close() {
        closed = true;
        // Wake accept on Linux kernels where closing its descriptor alone leaves it blocked.
        LocalSocket wake = new LocalSocket();
        try {
            wake.connect(new LocalSocketAddress(name));
        } catch (IOException ignored) {
            // The server may already have stopped.
        } finally {
            closeClient(wake);
        }
        try {
            server.close();
        } catch (IOException ignored) {
            // The socket is already going away.
        }
    }

    private static void closeClient(LocalSocket socket) {
        try {
            socket.close();
        } catch (IOException ignored) {
            // Nothing else needs this client socket.
        }
    }
}
