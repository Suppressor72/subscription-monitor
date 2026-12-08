"""Verify the Cursor login_required / manual fixes (2026-12-07).

Run: .venv/bin/python3 -m pytest -q tests/test_cursor_auth_states.py
"""
from __future__ import annotations

import time
from unittest import mock

from collectors import cursor as C
from collectors.common import derive_alerts


def test_expired_session_surfaces_login_required_not_masked():
    """The 13-day bug: login_required was overwritten by manual data stamped 'stale'."""
    live = C.provider_record(
        "cursor", plan="Pro", status="login_required", source="api", notes="expired"
    )
    with mock.patch.object(C, "_collect_api", return_value=live), \
         mock.patch.object(C, "read_manual_overrides", return_value={"cursor": {"pct_used": 11}}):
        out = C.collect()
    assert out["status"] == "login_required"
    assert out["source"] == "api"
    assert out.get("manual") is not True
    assert "11" not in str(out.get("windows"))  # seed value must not leak in


def test_transient_error_falls_back_to_manual_not_stale():
    """Network/HTTP errors still fall back, but stamped 'manual' with manual=True."""
    live = C.provider_record(
        "cursor", plan="Pro", status="error", source="api", notes="usage HTTP 503"
    )
    with mock.patch.object(C, "_collect_api", return_value=live), \
         mock.patch.object(C, "read_manual_overrides", return_value={"cursor": {"pct_used": 11, "cycle_start": "2026-07-19T00:00:00-04:00", "cycle_end": "2026-08-19T00:00:00-04:00"}}):
        out = C.collect()
    assert out["status"] == "manual"
    assert out["manual"] is True
    assert "NOT live" in out["notes"]
    w = out["windows"][0]
    assert w["pace"] == "manual"
    assert w["pct_time_elapsed"] is None  # never paint pace against a dead cycle
    assert w["manual"] is True


def test_no_override_returns_live_error_untouched():
    live = C.provider_record("cursor", status="error", source="api", notes="boom")
    with mock.patch.object(C, "_collect_api", return_value=live), \
         mock.patch.object(C, "read_manual_overrides", return_value={}):
        assert C.collect()["status"] == "error"


def test_live_ok_unchanged():
    live = C.provider_record("cursor", status="ok", source="api", windows=[{"name": "Monthly Quota", "pct_used": 3}])
    with mock.patch.object(C, "_collect_api", return_value=live):
        assert C.collect() is live


def test_derive_alerts_manual_is_warn_notice_never_red_zone():
    manual = C.provider_record(
        "cursor", status="manual", source="manual", manual=True,
        windows=[{"name": "Monthly Quota", "pct_used": 99, "pct_time_elapsed": None, "pace": "manual", "manual": True}],
    )
    alerts = derive_alerts([manual])
    assert len(alerts) == 1
    assert alerts[0]["level"] == "warn"
    assert "window" not in alerts[0]  # not a red-zone window alert


def test_derive_alerts_login_required_unchanged():
    lr = C.provider_record("cursor", status="login_required", source="api", notes="expired")
    alerts = derive_alerts([lr])
    assert alerts[0]["level"] == "warn"


def test_cookie_loader_prefixes_login_required_on_missing_session():
    """_load_cookie_header returns (None, 'login_required:...') when no live session."""
    class FakeJar(list):
        pass

    with mock.patch.object(C, "_best_cookie_file", return_value=C.Path("/tmp/Default/Cookies")), \
         mock.patch.object(C, "_token_row_exists", return_value=True), \
         mock.patch("browser_cookie3.chrome", return_value=FakeJar([mock.Mock(name="other", value="x")])):
        header, err = C._load_cookie_header()
    assert header is None
    assert err.startswith("login_required:")
    assert "expired" in err  # row exists → honest "expired", not "never logged in"


def test_cookie_loader_reports_never_logged_in_when_no_row():
    class FakeJar(list):
        pass

    with mock.patch.object(C, "_best_cookie_file", return_value=C.Path("/tmp/Default/Cookies")), \
         mock.patch.object(C, "_token_row_exists", return_value=False), \
         mock.patch("browser_cookie3.chrome", return_value=FakeJar([mock.Mock(name="other", value="x")])):
        header, err = C._load_cookie_header()
    assert header is None
    assert err.startswith("login_required:")
    assert "No WorkosCursorSessionToken" in err


def test_collect_api_maps_prefixed_error_to_login_required():
    with mock.patch.object(C, "_load_cookie_header", return_value=(None, "login_required:WorkosCursorSessionToken has expired — log in")):
        out = C._collect_api()
    assert out["status"] == "login_required"
    assert "expired" in out["notes"]
