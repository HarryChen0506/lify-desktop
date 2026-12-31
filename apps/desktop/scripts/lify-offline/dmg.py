"""Read-only comparison of single-segment ULMO Test images. No mount or extraction."""

import hashlib
import json
import mmap
import plistlib
import struct
import sys
from pathlib import Path


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read_image(data):
    """Validate the UDIF ranges used by the local builder before reading any block."""
    tail = data[-512:]
    if len(tail) != 512 or tail[:4] != b"koly" or struct.unpack_from(">I", tail, 60)[0] != 1:
        raise ValueError("expected single-segment UDIF")
    start, size = struct.unpack_from(">QQ", tail, 24)
    offset, length = struct.unpack_from(">QQ", tail, 216)
    if start or size != offset or offset + length != len(data) - 512 or length > 16 * 1024 * 1024:
        raise ValueError("invalid Test image data or plist extent")
    plist = data[offset:offset + length]
    tables = plistlib.loads(plist)["resource-fork"]["blkx"]
    blocks = {}
    cursor = 0
    for index, table in enumerate(tables):
        raw = table["Data"]
        if len(raw) < 204 or raw[:4] != b"mish" or len(raw) != 204 + 40 * struct.unpack_from(">I", raw, 200)[0]:
            raise ValueError("invalid blkx table")
        first, sectors, base = struct.unpack_from(">QQQ", raw, 8)
        for number, pos in enumerate(range(204, len(raw), 40)):
            kind, _, sector, count, address, length = struct.unpack_from(">IIQQQQ", raw, pos)
            if sector + count > sectors or base + address + length > size:
                raise ValueError("block outside Test image")
            if kind == 0xFFFFFFFF:
                if length or count or pos + 40 != len(raw):
                    raise ValueError("invalid blkx end")
                break
            if base + address != cursor:
                raise ValueError("non-contiguous Test image blocks")
            cursor += length
            blocks[index, number] = (kind, first + sector, count, base + address, length)
        else:
            raise ValueError("missing blkx end")
    if not blocks or cursor != size:
        raise ValueError("incomplete Test image data")
    return {
        "bytes": len(data), "sha256": digest(data), "segmentID": tail[64:80].hex(),
        "dataBytes": size, "dataSHA256": digest(memoryview(data)[:size]),
        "plistSHA256": digest(plist), "trailerSHA256": digest(tail),
    }, blocks


def compare(left, right):
    """Report changed encoded blocks separately from shifted offsets and trailer fields."""
    a, x = read_image(left)
    b, y = read_image(right)
    changed, shifted = [], []
    for key in sorted(x.keys() | y.keys()):
        p, q = x.get(key), y.get(key)
        if p and q and p[3] != q[3]:
            shifted.append(key)
        if p and q and p[:3] == q[:3] and p[4] == q[4]:
            if memoryview(left)[p[3]:p[3]+p[4]] == memoryview(right)[q[3]:q[3]+q[4]]:
                continue
        changed.append({"table": key[0], "block": key[1], "left": p, "right": q})
    same = len(left) == len(right) and all(
        left[i:i + 1048576] == right[i:i + 1048576] for i in range(0, len(left), 1048576)
    )
    return {
        "equal": same and a["sha256"] == b["sha256"], "images": [a, b],
        "changed": changed, "shifted": shifted,
        "trailerOffsets": [i for i in range(512) if left[i - 512] != right[i - 512]],
    }


if __name__ == "__main__":
    first, second = map(Path, sys.argv[1:])
    if first.samefile(second):
        raise ValueError("expected independent image files")
    with first.open("rb") as f, second.open("rb") as g:
        with mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as left_image:
            with mmap.mmap(g.fileno(), 0, access=mmap.ACCESS_READ) as right_image:
                print(json.dumps(compare(left_image, right_image)))
