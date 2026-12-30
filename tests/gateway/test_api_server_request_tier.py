"""An API request's ``service_tier`` / ``fast`` option reaches the wire, not just the label.

Transports send a tier only from ``request_overrides``; ``AIAgent(service_tier=...)`` alone is a
label. So a ``fast: true`` request on a tier-eligible route must carry the pinned params, on top of
the route's own request body, and a word like ``fast`` must parse through the shared tier table.
"""

from __future__ import annotations

import pytest

from gateway.platforms.api_server_request_options import _request_tier_agent_kwargs
from hermes_cli.models import resolve_fast_mode_overrides

_OPENAI = {"provider": "openai-api", "base_url": "https://api.openai.com/v1"}


@pytest.mark.parametrize("raw", ["priority", "fast", "FAST"])
def test_a_static_tier_request_pins_what_the_gate_allows(raw):
    runtime = {**_OPENAI, "request_overrides": {"extra_body": {"metadata": {"k": "v"}}}}

    kwargs = _request_tier_agent_kwargs(raw, "gpt-5.5", runtime)

    assert kwargs["service_tier"] == "priority"
    assert kwargs["request_overrides"] == {
        "extra_body": {"metadata": {"k": "v"}},  # the route's own body survives
        **resolve_fast_mode_overrides("gpt-5.5", tier="priority", **_OPENAI),
    }


def test_a_route_without_the_tier_pins_nothing():
    runtime = {"provider": "openrouter", "base_url": "https://openrouter.ai/api/v1"}

    kwargs = _request_tier_agent_kwargs("priority", "gpt-5.5", runtime)

    assert kwargs["service_tier"] == "priority"
    assert kwargs["request_overrides"] == {}


@pytest.mark.parametrize("raw", [None, "normal", "auto"])
def test_normal_and_bounded_modes_pin_nothing(raw):
    kwargs = _request_tier_agent_kwargs(raw, "gpt-5.5", dict(_OPENAI))

    assert kwargs["request_overrides"] == {}
    assert kwargs["service_tier"] == (None if raw in (None, "normal") else raw)
