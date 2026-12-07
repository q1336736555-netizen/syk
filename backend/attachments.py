"""Portable names and media formats accepted by clinical uploads and backups."""

import re
from pathlib import Path, PureWindowsPath


MAX_ATTACHMENT_BYTES = 32 * 1024 * 1024
MEDIA_TYPES = {
    ".pdf": "application/pdf",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
}


def valid_attachment_name(name: str) -> bool:
    if not re.fullmatch(r"[\w-][\w. -]{0,159}", name):
        return False
    if ".." in name or PureWindowsPath(name).suffix.lower() not in MEDIA_TYPES:
        return False
    device = name.split(".", 1)[0].rstrip().upper()
    return not re.fullmatch(r"CON|PRN|AUX|NUL|COM[0-9¹²³]|LPT[0-9¹²³]", device)


def valid_attachment_header(name: str, header: bytes) -> bool:
    extension = PureWindowsPath(name).suffix.lower()
    if extension == ".webp":
        return header.startswith(b"RIFF") and header[8:12] == b"WEBP"
    signatures = {
        ".pdf": (b"%PDF-",),
        ".png": (b"\x89PNG\r\n\x1a\n",),
        ".jpg": (b"\xff\xd8\xff",),
        ".jpeg": (b"\xff\xd8\xff",),
        ".gif": (b"GIF87a", b"GIF89a"),
    }
    return header.startswith(signatures.get(extension, ()))


def existing_attachment(directory: Path, name: str) -> Path | None:
    if not valid_attachment_name(name):
        return None
    path = directory / name
    if path.is_symlink() or path.is_junction() or path.resolve().parent != directory.resolve():
        return None
    return path if path.is_file() else None
