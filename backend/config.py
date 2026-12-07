from dataclasses import dataclass
from pathlib import Path
import sys


def portable_root() -> Path:
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parents[1]


def frontend_dist() -> Path:
    root = Path(getattr(sys, "_MEIPASS", portable_root()))
    return root / "frontend" / "dist"


@dataclass(frozen=True)
class Paths:
    data: Path

    @property
    def db(self) -> Path:
        return self.data / "oncovault.db"

    @property
    def attachments(self) -> Path:
        return self.data / "attachments"

    @property
    def exports(self) -> Path:
        return self.data / "exports"

    @property
    def backups(self) -> Path:
        return self.data / "backups"

    @property
    def runtime(self) -> Path:
        return self.data / ".runtime"

    def create(self) -> None:
        for path in (self.data, self.attachments, self.exports, self.backups, self.runtime):
            self.check_path(path)
            path.mkdir(mode=0o700, parents=True, exist_ok=True)
        for suffix in ("", "-journal", "-wal", "-shm"):
            self.check_path(self.data / (self.db.name + suffix))

    def check_path(self, path: Path) -> None:
        if path.is_symlink() or path.is_junction() or path.resolve() != path.absolute():
            raise ValueError(f"Portable data path redirects outside its configured location: {path.name}")
