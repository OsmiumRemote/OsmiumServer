import errno
import os
import socket
import stat
from pathlib import Path


BRIDGE = Path("/osmium/feedback/bridge")
NAME = "main.sock"


def is_bound(path):
    with open("/proc/net/unix", "rb") as sockets:
        for line in sockets:
            fields = line.rstrip(b"\n").split(None, 7)
            if len(fields) == 8 and fields[7] == os.fsencode(path):
                return True
    return False


def identity(directory):
    entry = os.stat(NAME, dir_fd=directory, follow_symlinks=False)
    if not stat.S_ISSOCK(entry.st_mode) or entry.st_uid != 0 or entry.st_nlink != 1:
        raise RuntimeError("Unexpected feedback bridge socket metadata")
    return entry.st_dev, entry.st_ino, entry.st_ctime_ns


def prepare(bridge):
    if bridge.resolve(strict=True) != bridge:
        raise RuntimeError("Unexpected feedback bridge directory")
    directory = os.open(bridge, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY)
    try:
        parent = os.fstat(directory)
        if parent.st_uid != 0 or parent.st_mode & 0o022:
            raise RuntimeError("Unsafe feedback bridge directory permissions")
        path = bridge / NAME
        try:
            original = identity(directory)
        except FileNotFoundError:
            return
        if is_bound(path):
            raise RuntimeError("Feedback bridge socket is still bound")
        with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as probe:
            probe.settimeout(1)
            if probe.connect_ex(os.fspath(path)) != errno.ECONNREFUSED:
                raise RuntimeError("Feedback bridge socket has not been confirmed stale")
        if is_bound(path) or identity(directory) != original:
            raise RuntimeError("Feedback bridge socket changed during startup")
        os.unlink(NAME, dir_fd=directory)
        print("Removed stale feedback bridge socket before starting ingress")
    finally:
        os.close(directory)


if __name__ == "__main__":
    prepare(BRIDGE)
