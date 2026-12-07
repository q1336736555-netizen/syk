from contextlib import closing
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.database import connect
from backend.main import create_app


def pytest_configure(config):
    (Path(config.rootpath) / ".local-tmp").mkdir(exist_ok=True)


@pytest.fixture
def client(tmp_path):
    with TestClient(create_app(tmp_path / "data"), base_url="http://127.0.0.1") as client:
        yield client


@pytest.fixture
def paths(client):
    return client.app.state.paths


@pytest.fixture
def db(paths):
    with closing(connect(paths.db)) as conn:
        yield conn
