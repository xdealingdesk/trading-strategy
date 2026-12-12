"""Local RFC 6455 fixture. No broker, account, real token or external network."""
import base64
import hashlib
import json
import socket
import struct
import subprocess
import sys
import time
import uuid
from datetime import datetime, timedelta, timezone


def read_exact(stream, count):
    data = stream.read(count)
    if not data or len(data) != count:
        raise AssertionError("WebSocket ended early")
    return data


def read_request(stream):
    assert stream.readline() == b"GET /api/operator/stream HTTP/1.1\r\n"
    headers = {}
    while (line := stream.readline()) != b"\r\n":
        k, v = line.decode().split(":", 1)
        headers[k.lower()] = v.strip()
    assert "authorization" not in headers and "cookie" not in headers
    key = headers["sec-websocket-key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
    return base64.b64encode(hashlib.sha1(key.encode()).digest())


def read_json(stream):
    op, size = read_exact(stream, 2)
    assert op == 129 and size & 128
    size &= 127
    if size == 126:
        size = struct.unpack("!H", read_exact(stream, 2))[0]
    mask = read_exact(stream, 4)
    data = read_exact(stream, size)
    return json.loads(bytes(b ^ mask[i % 4] for i, b in enumerate(data)))


def accept(listener):
    conn, _ = listener.accept()
    conn.settimeout(5)
    with conn.makefile("rb") as stream:
        key = read_request(stream)
        conn.sendall(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                     b"Sec-WebSocket-Accept: " + key + b"\r\n\r\n")
        auth = read_json(stream)
        assert auth == {"type": "auth", "token": "loopback-test-only"}
    return conn


def frame(payload, op=129):
    n = len(payload)
    size = (bytes([n]) if n < 126 else b"\x7e" + struct.pack("!H", n) if n <= 65535 else b"\x7f" + struct.pack("!Q", n))
    return bytes([op]) + size + payload


def snapshot(seq, stale=False, verified=True, *, enabled=False, old=False, ticket=12345678901234567890):
    now = datetime.now(timezone.utc)
    stamp = now.isoformat()
    position = dict(positionId=ticket, positionTicket=str(ticket),
                    login=1101, magicNumber=3001, symbol="TEST.", side="LONG", lots=0.25, priceOpen=10,
                    priceCurrent=11, stopLoss=9, takeProfit=0, floatingProfit=3.25, swap=0)
    strategy = dict(magic=3001, login=1101, symbol="TEST.", brokerVerified=verified, accountVerified=True,
                    state="VERIFIED", executionStatus="ACTIVE", online=True, heartbeatUtc=stamp,
                    brokerAsOfUtc=(now - timedelta(seconds=12 if old else 0)).isoformat(),
                    review={"bindingId": "owner-test", "note": "z" * 40000}, positions=[position], accountPositions=[position])
    quote = dict(magic=3001, symbol="TEST.", bid=11, ask=11.05, digits=2, fresh=True,
                 timeUtc=(now - timedelta(seconds=10 if stale else 0)).isoformat().replace("+00:00", "Z"))
    return json.dumps(dict(type="snapshot", seq=seq, asOfUtc=stamp, quotes=[quote], closeEnabled=enabled,
                           portfolio=dict(strategies=[strategy]))).encode()


def orders(listener, fixture):
    with subprocess.Popen([fixture, str(listener.getsockname()[1])], stdout=subprocess.PIPE, stderr=subprocess.PIPE) as proc:
        try:
            with accept(listener) as stream, stream.makefile("rb") as messages:
                stream.sendall(frame(snapshot(1)) + frame(snapshot(2, stale=True, enabled=True))
                               + frame(snapshot(3, old=True, enabled=True))
                               + frame(snapshot(4, verified=False, enabled=True)) + frame(snapshot(5, enabled=True)))
                order = read_json(messages)
                rid = order["requestId"]
                assert uuid.UUID(rid).version == 4 and rid == str(uuid.UUID(rid))
                assert datetime.fromisoformat(order["issuedUtc"].replace("Z", "+00:00")).utcoffset() == timedelta(0)
                assert order == dict(type="close", requestId=rid, magic=3001, bindingId="owner-test",
                                     positionTicket="12345678901234567890", lots=0.25, side="LONG",
                                     issuedUtc=order["issuedUtc"])
                for status in ("PENDING", "CLOSED"):
                    stream.sendall(frame(json.dumps(dict(type="execution", requestId=rid, status=status, reason="ok")).encode()))
                time.sleep(2.2)  # MT5 operator endpoint limits close instructions to one per 2 seconds
                stream.sendall(frame(snapshot(6, enabled=True)))
                second = 12345678901234567891
                stream.sendall(frame(snapshot(7, enabled=True, ticket=second)))
                lost = read_json(messages)
                assert lost["requestId"] != rid and lost["positionTicket"] == str(second)
                # Break the transport after receiving the order, before sending a receipt.
            with accept(listener) as stream:
                time.sleep(2.2)
                stream.sendall(frame(snapshot(1, enabled=True, ticket=second)))
                stream.sendall(frame(struct.pack("!H", 4401), 136))
                out, err = proc.communicate(timeout=6)
            assert proc.returncode == 0 and b"no replay passed" in out, (out, err)
        finally:
            if proc.poll() is None:
                proc.kill()
                print(proc.communicate())


def main(production, client, fixture):
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        listener.listen(4)
        listener.settimeout(6)
        url = f"ws://127.0.0.1:{listener.getsockname()[1]}/api/operator/stream"
        for invalid in (url, url.replace("ws:", "wss:") + "?access_token=bad", url.replace("ws:", "https:")):
            result = subprocess.run([production, invalid], input=b"test-secret\n", capture_output=True, timeout=3)
            assert result.returncode == 2 and b"test-secret" not in result.stdout + result.stderr
        with subprocess.Popen([client, url], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE) as proc:
            proc.stdin.write(b"loopback-test-only\n")
            proc.stdin.flush()
            try:
                with accept(listener) as stream:
                    data = snapshot(1)
                    stream.sendall(frame(data[:84], 1) + frame(data[84:], 128))
                    stream.sendall(frame(snapshot(2, stale=True, verified=False)))
                    stream.sendall(frame(snapshot(2)))  # duplicate sequence must invalidate session
                    time.sleep(0.1)
                with accept(listener) as stream:
                    stream.sendall(frame(snapshot(1).replace(b'"magicNumber": 3001', b'"magicNumber": 1234')))
                    time.sleep(0.1)
                with accept(listener) as stream:
                    stream.sendall(frame(snapshot(1)))
                    stream.sendall(frame(struct.pack("!H", 4401), 136))
                    stdout, stderr = proc.communicate(timeout=5)
            finally:
                if proc.poll() is None:
                    proc.kill()
                    print(proc.communicate())
        assert proc.returncode == 3, (stdout, stderr)
        assert stdout.count(b"snapshot ") == 3 and stdout.count(b"12345678901234567890 LONG") == 2, stdout
        assert stdout.count(b"live positions=1") == 2 and b"stale positions=unknown" in stdout, stdout
        assert stderr.count(b"invalid frame") == 2, stderr
        assert b"loopback-test-only" not in stdout + stderr and b"Refresh" in stderr
        print("WinHTTP auth, fragmentation, 64-bit tickets, staleness, identity, reconnect, expiry passed")
        orders(listener, fixture)


if __name__ == "__main__":
    main(*sys.argv[1:])
