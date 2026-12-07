"""Check the built desktop bundle against the installed Phase 1 backend."""
from html.parser import HTMLParser
from pathlib import Path
import sys
import tempfile
from urllib.parse import urljoin, urlsplit

sys.dont_write_bytecode = True
FRONTEND = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(FRONTEND.parent))

from fastapi.testclient import TestClient
from backend.main import create_app


class AssetLinks(HTMLParser):
    def __init__(self):
        super().__init__()
        self.urls = []
        self.tokens = []

    def handle_starttag(self, tag, attrs):
        fields = dict(attrs)
        if tag == "meta" and fields.get("name") == "oncovault-token":
            self.tokens.append(fields.get("content"))
        if tag == "script" and fields.get("src"):
            self.urls.append(fields["src"])
        if tag == "link" and fields.get("rel") in ("stylesheet", "modulepreload"):
            self.urls.append(fields["href"])


def verify():
    scratch = FRONTEND / ".local"
    scratch.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=scratch) as local:
        app = create_app(Path(local) / "data", require_local_token=True)
        with TestClient(app) as client:
            html = (FRONTEND / "dist/index.html").read_bytes()
            parser = AssetLinks()
            parser.feed(html.decode("utf-8"))
            assert parser.urls
            assert not parser.tokens
            for page in ("/", "/index.html", "/cases/1"):
                response = client.get(page)
                rendered = AssetLinks()
                rendered.feed(response.text)
                assert rendered.tokens == [app.state.local_token] and rendered.urls == parser.urls
                tag = f'<meta name="oncovault-token" content="{rendered.tokens[0]}">'.encode()
                assert response.status_code == 200 and response.content.replace(tag, b"", 1) == html
                assert response.headers["cache-control"] == "no-store"
                assert client.get(page, headers={"If-None-Match": "*"}).status_code == 200
                assert client.get(page, headers={"Origin": "http://localhost:5173"}).status_code == 403
                head = client.head(page)
                assert not head.content and int(head.headers["content-length"]) == len(response.content)
                for src in parser.urls:
                    asset = client.get(urlsplit(urljoin("http://testserver" + page, src)).path)
                    assert asset.status_code == 200 and asset.content != html
            files = list((FRONTEND / "dist/assets").iterdir())
            for file in files:
                served = client.get("/assets/" + file.name)
                assert served.status_code == 200 and served.content == file.read_bytes()
            assert client.get("/api/cases").status_code == 401
            headers = {"X-OncoVault-Token": rendered.tokens[0]}
            assert len(client.get("/api/cases", headers=headers).json()) == 4
            assert client.get("/api/missing", headers=headers).status_code == 404
        with TestClient(create_app(Path(local) / "data")) as client:
            assert client.get("/").content == html and client.get("/api/health").is_success
        print(f"PASS: SPA root and deep route, {len(files)} production assets, injected desktop token, "
              "4 seeded cases, token-free dev mode")


if __name__ == "__main__":
    verify()
