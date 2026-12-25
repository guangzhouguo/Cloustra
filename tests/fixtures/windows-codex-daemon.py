"""Local protocol fixture only: never opens an account or starts an agent turn."""
import base64
import hashlib
import json
import socket
import struct
import sys
import ctypes

path, home = sys.argv[1:]
if hasattr(socket, "AF_UNIX"):
    server = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
    server.bind(path)
else:
    # CPython does not expose Windows AF_UNIX. Exercise the same Winsock
    # provider used by the native Codex executable, without an agent runtime.
    ws = ctypes.WinDLL("ws2_32", use_last_error=True)
    ws.socket.restype = ws.accept.restype = ctypes.c_size_t
    ws.socket.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_int]
    ws.accept.argtypes = [ctypes.c_size_t, ctypes.c_void_p, ctypes.c_void_p]
    ws.bind.argtypes = [ctypes.c_size_t, ctypes.c_void_p, ctypes.c_int]
    ws.listen.argtypes = [ctypes.c_size_t, ctypes.c_int]
    ws.recv.argtypes = ws.send.argtypes = [ctypes.c_size_t, ctypes.c_void_p, ctypes.c_int, ctypes.c_int]
    ws.closesocket.argtypes = [ctypes.c_size_t]
    invalid = ctypes.c_size_t(-1).value

    class WindowsSocket:
        def __init__(self, handle):
            if handle == invalid:
                raise OSError(ws.WSAGetLastError(), "Winsock Unix socket unavailable")
            self.handle = handle

        def listen(self, count):
            if ws.listen(self.handle, count):
                raise OSError(ws.WSAGetLastError(), "listen failed")

        def accept(self):
            return WindowsSocket(ws.accept(self.handle, None, None)), None

        def recv(self, count):
            buffer = ctypes.create_string_buffer(count)
            size = ws.recv(self.handle, buffer, count, 0)
            if size < 0:
                raise OSError(ws.WSAGetLastError(), "receive failed")
            return buffer.raw[:size]

        def sendall(self, data):
            while data:
                buffer = ctypes.create_string_buffer(data)
                count = ws.send(self.handle, buffer, len(data), 0)
                if count <= 0:
                    raise OSError(ws.WSAGetLastError(), "send failed")
                data = data[count:]

        def close(self):
            ws.closesocket(self.handle)

    server = WindowsSocket(ws.socket(1, 1, 0))
    encoded = path.encode("utf-8")
    if len(encoded) >= 108:
        raise ValueError("fixture path too long")
    address = ctypes.create_string_buffer(struct.pack("H", 1) + encoded + b"\0" * (108 - len(encoded)))
    if ws.bind(server.handle, address, 110):
        raise OSError(ws.WSAGetLastError(), "bind failed")
server.listen(1)
print("ready", flush=True)
connection, _ = server.accept()


def receive(count):
    result = b""
    while len(result) < count:
        chunk = connection.recv(count - len(result))
        if not chunk:
            raise EOFError()
        result += chunk
    return result


try:
    header = b""
    while not header.endswith(b"\r\n\r\n"):
        header += receive(1)
        if len(header) > 16384:
            raise ValueError("handshake too large")
    fields = dict(line.split(": ", 1) for line in header.decode().split("\r\n")[1:] if ": " in line)
    key = next(value for name, value in fields.items() if name.lower() == "sec-websocket-key")
    accept = base64.b64encode(hashlib.sha1((key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11").encode()).digest())
    connection.sendall(b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: " + accept + b"\r\n\r\n")
    while True:
        first, second = receive(2)
        if first & 15 == 8:
            break
        size = second & 127
        if size == 126:
            size = struct.unpack("!H", receive(2))[0]
        elif size == 127:
            size = struct.unpack("!Q", receive(8))[0]
        if size > 65536:
            raise ValueError("frame too large")
        mask = receive(4) if second & 128 else b""
        data = receive(size)
        if mask:
            data = bytes(value ^ mask[index % 4] for index, value in enumerate(data))
        message = json.loads(data)
        if "id" not in message:
            continue
        if message["method"] == "initialize":
            result = {"codexHome": home, "platformOs": "windows"}
        elif message["method"] == "account/read":
            result = {"requiresOpenaiAuth": False, "account": None}
        else:
            raise ValueError("unexpected mutation")
        payload = json.dumps({"id": message["id"], "result": result}).encode()
        connection.sendall((bytes([129, len(payload)]) if len(payload) < 126 else bytes([129, 126]) + struct.pack("!H", len(payload))) + payload)
except EOFError:
    pass
finally:
    connection.close()
    server.close()
