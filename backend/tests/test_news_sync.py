from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace

import pytest

from hl_app import workers
from hl_app.services import news_sync
from hl_app.services.news_sync_store import SyncStoreError

FIXTURE = Path(__file__).parents[2] / "tests/fixtures/integrations/hl_trader_news_sync_v1.json"


def fixture_bytes() -> bytes:
    return FIXTURE.read_bytes()


def test_sync_fixture_preserves_chinese_null_time_and_multiple_relations() -> None:
    response = news_sync.parse_response(fixture_bytes())
    assert response.source_instance == "stock-data-fixture"
    assert response.sources[0].allowed_domain == "example.com"
    assert response.sources[0].source_status == "blocked"
    assert response.items[0].published_at is None
    assert response.items[0].revision == 2
    assert len(response.items[-1].relations) == 2
    assert response.items[-1].title_zh == "共享测试资讯"


def test_source_allowed_domain_is_optional() -> None:
    value = json.loads(fixture_bytes())
    value["sources"][0].pop("allowed_domain")
    response = news_sync.parse_response(json.dumps(value).encode())
    assert response.sources[0].allowed_domain is None


def test_unknown_dto_field_and_invalid_json_are_rejected() -> None:
    value = json.loads(fixture_bytes())
    value["unexpected"] = True
    with pytest.raises(news_sync.NewsSyncError, match="严格 DTO"):
        news_sync.parse_response(json.dumps(value).encode())
    with pytest.raises(news_sync.NewsSyncError, match="严格 DTO"):
        news_sync.parse_response(b"not-json")


class Response:
    def __init__(self, payload: bytes) -> None:
        self.payload = payload

    def read(self, _limit: int) -> bytes:
        return self.payload

    def __enter__(self):
        return self

    def __exit__(self, *_args):
        return None


class Opener:
    def __init__(self, payload: bytes) -> None:
        self.payload = payload
        self.request = None

    def open(self, request, timeout):
        self.request = request
        return Response(self.payload)


def test_client_uses_fixed_https_path_and_bounded_response() -> None:
    opener = Opener(fixture_bytes())
    client = news_sync.NewsSyncClient("https://stock-data.example.com", "stock-data-fixture", "x" * 32, opener=opener)
    response = client.fetch("opaque cursor")
    assert response.next_cursor == "opaque-cursor-4"
    assert opener.request.full_url.startswith("https://stock-data.example.com/api/v1/integrations/hl-trader/news/sync?")
    assert "cursor=opaque+cursor" in opener.request.full_url
    with pytest.raises(news_sync.NewsSyncError, match="HTTPS"):
        news_sync.NewsSyncClient("http://stock-data.example.com", "source", "x" * 32)
    with pytest.raises(news_sync.NewsSyncError, match="长度不足"):
        news_sync.NewsSyncClient("https://stock-data.example.com", "source", "short")
    oversized = news_sync.NewsSyncClient(
        "https://stock-data.example.com", "stock-data-fixture", "x" * 32,
        opener=Opener(b"x" * (news_sync.MAX_RESPONSE_BYTES + 1)),
    )
    with pytest.raises(news_sync.NewsSyncError, match="2 MiB"):
        oversized.fetch(None)


def test_sync_worker_requires_explicit_enable_and_no_local_enhancement(monkeypatch) -> None:
    monkeypatch.setenv("HL_APP_COLLECTORS_ENABLED", "true")
    monkeypatch.setenv("HL_APP_NEWS_SYNC_ENABLED", "false")
    lifecycle = type("Lifecycle", (), {"ensure_healthy": lambda self: None})()
    assert workers._run_once("postgresql://runtime", "news_sync", lifecycle)["status"] == "disabled"
    monkeypatch.setenv("HL_APP_NEWS_SYNC_ENABLED", "true")
    monkeypatch.setenv("HL_APP_ENHANCEMENT_ENABLED", "true")
    with pytest.raises(workers.ConfigError, match="ENHANCEMENT_ENABLED=false"):
        workers._run_once("postgresql://runtime", "news_sync", lifecycle)


@pytest.mark.parametrize("collectors,sync", [("false", "true"), ("true", "false"), ("false", "false")])
def test_sync_master_and_task_switches_apply_to_both_worker_entries(monkeypatch, collectors, sync):
    monkeypatch.setenv("HL_APP_COLLECTORS_ENABLED", collectors)
    monkeypatch.setenv("HL_APP_NEWS_SYNC_ENABLED", sync)
    monkeypatch.setattr(news_sync, "run", lambda *_args: pytest.fail("disabled sync must not run"))
    monkeypatch.setattr(workers, "assert_active", lambda *_args: pytest.fail("disabled sync must not query DB"))
    lifecycle = SimpleNamespace(ensure_healthy=lambda: pytest.fail("disabled sync must not acquire a lifecycle"))
    assert workers._run_once("unused", "news_sync", lifecycle) == {"status": "disabled", "kind": "news_sync"}
    assert workers.run_once("unused", "news_sync") == {"status": "disabled", "kind": "news_sync"}


class StopScheduler(Exception):
    pass


@pytest.fixture
def scheduler(monkeypatch):
    for key, value in {
        "HL_APP_SCHEDULER_ENABLED": "true", "HL_APP_NEWS_SYNC_ENABLED": "true",
        "HL_APP_NEWS_SYNC_INTERVAL_SECONDS": "60", "HL_APP_RISK_MONITOR_INTERVAL_SECONDS": "30",
        "HL_APP_REBALANCE_MONITOR_INTERVAL_SECONDS": "30",
    }.items():
        monkeypatch.setenv(key, value)

    class Lifecycle:
        closed = False
        lost = False

        def acquire(self):
            pass

        def ensure_healthy(self):
            if self.lost:
                raise RuntimeError("worker 生命周期锁连接失效")

        def close(self):
            self.closed = True

    lifecycle = Lifecycle()
    monkeypatch.setattr(workers, "WorkerLifecycle", lambda _url: lifecycle)
    clock = SimpleNamespace(now=0, stop_at=65)

    def sleep(seconds):
        clock.now += seconds
        if clock.now >= clock.stop_at:
            raise StopScheduler()

    monkeypatch.setattr(workers, "time", SimpleNamespace(monotonic=lambda: clock.now, sleep=sleep))
    return lifecycle, clock


@pytest.mark.parametrize("error", [news_sync.NewsSyncError("HTTP 503", 503), SyncStoreError("来源映射冲突")])
def test_sync_failure_retries_next_interval_and_keeps_monitors_running(monkeypatch, scheduler, caplog, error):
    lifecycle, clock = scheduler
    calls = []

    def run_once(_url, kind, _lifecycle, **_kwargs):
        calls.append((kind, clock.now))
        if kind == "news_sync" and sum(task == kind for task, _ in calls) == 1:
            raise error

    monkeypatch.setattr(workers, "_run_once", run_once)
    with pytest.raises(StopScheduler):
        workers.run_scheduler("unused")
    assert [time for task, time in calls if task == "news_sync"] == [0, 60]
    assert [time for task, time in calls if task == "pair_risk"] == [0, 30, 60]
    assert [time for task, time in calls if task == "pair_rebalance"] == [0, 30, 60]
    assert "保留已提交游标" in caplog.text
    assert lifecycle.closed


def test_sync_retry_delay_starts_after_failed_request_finishes(monkeypatch, scheduler):
    _lifecycle, clock = scheduler
    clock.stop_at = 105
    attempts = []

    def run_once(_url, kind, _lifecycle, **_kwargs):
        if kind == "news_sync":
            attempts.append(clock.now)
            clock.now += 20
            raise news_sync.NewsSyncError("timeout")

    monkeypatch.setattr(workers, "_run_once", run_once)
    with pytest.raises(StopScheduler):
        workers.run_scheduler("unused")
    assert attempts == [0, 80]


def test_sync_error_does_not_hide_lost_worker_lifecycle(monkeypatch, scheduler):
    lifecycle, _clock = scheduler

    def run_once(_url, kind, _lifecycle, **_kwargs):
        if kind == "news_sync":
            lifecycle.lost = True
            raise news_sync.NewsSyncError("HTTP 503", 503)

    monkeypatch.setattr(workers, "_run_once", run_once)
    with pytest.raises(RuntimeError, match="worker 生命周期锁连接失效"):
        workers.run_scheduler("unused")
    assert lifecycle.closed
