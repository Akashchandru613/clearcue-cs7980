"""Read selected members of a remote zip over HTTP range requests (stdlib only).

Used to fetch a subset of the GRID corpus without downloading whole archives:
    python3 -I scripts/remote_zip.py list <url> [limit]
"""
import io
import sys
import urllib.request
import zipfile


class RangeFile(io.RawIOBase):
    """Seekable read-only file over HTTP range requests, with a small block cache."""

    BLOCK = 1 << 19

    def __init__(self, url):
        self.url = url
        req = urllib.request.Request(url, method="HEAD")
        with urllib.request.urlopen(req, timeout=60) as r:
            self.size = int(r.headers["Content-Length"])
        self.pos = 0
        self.cache = {}
        self.fetched = 0

    def readable(self):
        return True

    def seekable(self):
        return True

    def tell(self):
        return self.pos

    def seek(self, offset, whence=0):
        self.pos = offset if whence == 0 else self.pos + offset if whence == 1 else self.size + offset
        return self.pos

    def _block(self, i):
        if i not in self.cache:
            start = i * self.BLOCK
            end = min(self.size, start + self.BLOCK) - 1
            req = urllib.request.Request(self.url, headers={"Range": f"bytes={start}-{end}"})
            for attempt in range(4):
                try:
                    with urllib.request.urlopen(req, timeout=120) as r:
                        data = r.read()
                    break
                except Exception:
                    if attempt == 3:
                        raise
            self.fetched += len(data)
            if len(self.cache) > 64:
                self.cache.clear()
            self.cache[i] = data
        return self.cache[i]

    def readinto(self, b):
        n = min(len(b), self.size - self.pos)
        out = 0
        while out < n:
            i, off = divmod(self.pos, self.BLOCK)
            chunk = self._block(i)[off : off + n - out]
            b[out : out + len(chunk)] = chunk
            out += len(chunk)
            self.pos += len(chunk)
        return out


def open_remote(url):
    f = RangeFile(url)
    return zipfile.ZipFile(io.BufferedReader(f, buffer_size=1 << 16)), f


if __name__ == "__main__":
    if sys.argv[1] == "list":
        z, f = open_remote(sys.argv[2])
        names = z.namelist()
        limit = int(sys.argv[3]) if len(sys.argv) > 3 else 20
        print(len(names), "members; first:", *names[:limit], sep="\n  ")
        print(f"fetched {f.fetched / 1e6:.1f} MB")
