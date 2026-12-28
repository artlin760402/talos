"""Retry and cache-replay image shrinks tell the model the original pixel size (the ``vision_analyze``
disclosure), in the built request only: ``api_messages`` never holds a note."""

from __future__ import annotations

import base64
import copy
import io
import json
import re
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import pytest

from agent.compaction.media import apply_cached_image_shrinks, shrink_and_cache_image_parts
from run_agent import AIAgent

PIL_Image = pytest.importorskip("PIL.Image")

_NOTE_RE = re.compile(r"Image downscaled from (\d+)x(\d+) to (\d+)x(\d+) for vision")
_MODELS = {
    "chat_completions": "google/gemini-4-neon",
    "anthropic_messages": "claude-sonnet-4-5",
    "codex_responses": "gpt-5",
    "bedrock_converse": "anthropic.claude-sonnet-4-5-v1:0",
}
_HINT = "look\n[Image attached at: C:/x/native-inputs/" + "a" * 64 + "/pic.png]"


def _png_url(width: int, height: int) -> str:
    buf = io.BytesIO()
    PIL_Image.new("RGB", (width, height), (30, 90, 160)).save(buf, format="PNG")
    return "data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()


def _size(url: str) -> tuple[int, int]:
    with PIL_Image.open(io.BytesIO(base64.b64decode(url.partition(",")[2]))) as image:
        return image.size


def _img(url: str) -> dict:
    return {"type": "image_url", "image_url": {"url": url}}


def _text(text: str) -> dict:
    return {"type": "text", "text": text}


def _user(*parts: dict) -> dict:
    return {"role": "user", "content": list(parts)}


def _tool_round(index: int, *parts: dict) -> list[dict]:
    call = {"id": f"t{index}", "type": "function", "function": {"name": "read_file", "arguments": "{}"}}
    return [{"role": "assistant", "content": "", "tool_calls": [call]},
            {"role": "tool", "tool_call_id": f"t{index}", "content": list(parts)}]


def _notes(node) -> list[tuple[tuple[int, int], tuple[int, int]]]:
    """``(original, sent)`` size of every note anywhere in a request."""
    if isinstance(node, dict):
        return [n for value in node.values() for n in _notes(value)]
    if isinstance(node, list):
        return [n for value in node for n in _notes(value)]
    found = _NOTE_RE.findall(node) if isinstance(node, str) else []
    return [((int(a), int(b)), (int(c), int(d))) for a, b, c, d in found]


@pytest.fixture
def agent() -> AIAgent:
    tools = [{"type": "function", "function": {
        "name": "read_file", "description": "read", "parameters": {"type": "object", "properties": {}}}}]
    with (
        patch("tools.schemas.get_tool_definitions", return_value=tools),
        patch("tools.schemas.check_toolset_requirements", return_value={}),
        patch("agent.process_bootstrap.OpenAI"),
    ):
        built = AIAgent(
            api_key="test-key-1234567890", base_url="https://inference-api.nousresearch.com/v1", provider="nous",
            model=_MODELS["chat_completions"], quiet_mode=True, skip_context_files=True, skip_memory=True,
        )
    built.client = MagicMock()
    built._cached_system_prompt = "You are helpful."
    built._use_prompt_caching = False
    built._model_supports_vision = lambda: True
    built.save_trajectories = False
    return built


def _build(agent: AIAgent, messages: list, mode: str = "chat_completions", **kwargs) -> list:
    agent.api_mode, agent.model = mode, _MODELS[mode]
    built = agent._build_api_kwargs(messages, **kwargs)
    return built["input" if mode == "codex_responses" else "messages"]


def _shrunk(agent: AIAgent, messages: list, max_dimension: int = 1000) -> list:
    assert shrink_and_cache_image_parts(agent, messages, max_dimension=max_dimension)
    return messages


def _response() -> SimpleNamespace:
    message = SimpleNamespace(content="ok", tool_calls=None, reasoning_content=None, reasoning=None)
    response = SimpleNamespace(choices=[SimpleNamespace(message=message, finish_reason="stop")], model="m")
    response.usage = None
    return response


def _provider(agent: AIAgent, cap: list[int]) -> list[list]:
    """A provider that rejects images over ``cap[0]`` pixels; returns every request's messages."""
    sent: list[list] = []

    def _create(**kwargs):
        sent.append(json.loads(json.dumps(kwargs["messages"])))
        urls = [p["image_url"]["url"] for m in sent[-1] if isinstance(m.get("content"), list)
                for p in m["content"] if p.get("type") == "image_url"]
        if any(max(_size(url)) > cap[0] for url in urls):
            error = Exception(f"At least one of the image dimensions exceed max allowed size: {cap[0]} pixels")
            error.status_code = 400
            raise error
        return _response()

    agent.client.chat.completions.create.side_effect = _create
    return sent


def test_native_attachment_keeps_one_note_with_the_true_size_through_retry_replay_and_reshrink(agent):
    """Through ``run_conversation``: the attachment hint makes request assembly rebuild every text part."""
    original = _png_url(3000, 2000)
    cap = [1000]
    sent = _provider(agent, cap)
    with (
        patch.object(agent, "_persist_session"), patch.object(agent, "_save_trajectory"),
        patch.object(agent, "_cleanup_task_resources"),
    ):
        first = agent.run_conversation([_text(_HINT), _img(original)])
        cap[0] = 600  # the replayed, once-shrunk image is rejected again: a second pass on top of the first
        second = agent.run_conversation("again", conversation_history=first["messages"])
        third = agent.run_conversation("more", conversation_history=second["messages"])

    assert first["completed"] and second["completed"] and third["completed"]
    turn = [next(m for m in request if m["role"] == "user")["content"] for request in sent]
    assert [_notes(content) for content in turn[:3]] == [[], [((3000, 2000), (750, 500))], [((3000, 2000), (750, 500))]]
    encoded = _size(turn[3][1]["image_url"]["url"])
    assert max(encoded) <= 600
    assert _notes(turn[3]) == _notes(turn[4]) == [((3000, 2000), encoded)]
    assert json.dumps(turn[3]) == json.dumps(turn[4])  # byte-identical between turns
    assert _notes(third["messages"]) == [] and third["messages"][0]["content"][1]["image_url"]["url"] == original


@pytest.mark.parametrize("mode", list(_MODELS))
def test_every_wire_format_notes_only_the_shrunk_image_without_touching_the_input(agent, mode):
    history = [_user(_text("compare"), _img(_png_url(3000, 2000)), _img(_png_url(40, 30)), _text("end"))]
    messages = _shrunk(agent, copy.deepcopy(history))
    before = copy.deepcopy(messages)

    built = _build(agent, messages, mode)

    blocks = built[-1]["content"]
    assert _notes(blocks) == [((3000, 2000), (750, 500))]
    assert _notes(blocks[2]) and [_notes(blocks[i]) for i in (0, 1, 3, 4)] == [[], [], [], []]
    assert blocks[2].get("type") == {"codex_responses": "input_text", "bedrock_converse": None}.get(mode, "text")
    assert messages == before and _notes(messages) == []
    assert repr(_build(agent, messages, mode)) == repr(built)


@pytest.mark.parametrize("mode", [m for m in _MODELS if m != "bedrock_converse"])
def test_tool_result_image_is_noted_inside_its_result(agent, mode):
    messages = _shrunk(agent, [_user(_text("go")), *_tool_round(0, _img(_png_url(3000, 2000)))])
    agent.api_mode, agent.model = mode, _MODELS[mode]

    built = agent._build_api_kwargs(messages)
    if mode == "codex_responses":
        built = agent._get_transport().preflight_kwargs(built, allow_stream=False)
        parts = built["input"][-1]["output"]
    else:
        last = built["messages"][-1]["content"]
        parts = last if mode == "chat_completions" else last[0]["content"]

    assert len(parts) == 2 and _notes(parts) == [((3000, 2000), (750, 500))]


def test_anthropic_native_image_part_is_noted(agent):
    data = _png_url(3000, 2000).partition(",")[2]
    part = {"type": "image", "source": {"type": "base64", "media_type": "image/png", "data": data}}
    messages = _shrunk(agent, [_user(part)])

    blocks = _build(agent, messages, "anthropic_messages")[-1]["content"]

    assert [b["type"] for b in blocks] == ["image", "text"] and _notes(blocks) == [((3000, 2000), (750, 500))]


def test_identical_images_are_both_noted_and_indistinguishable_sources_are_not(agent):
    twice = _shrunk(agent, [_user(_img(_png_url(3000, 2000)), _img(_png_url(3000, 2000)))])
    assert _notes(_build(agent, twice)) == [((3000, 2000), (750, 500))] * 2

    other = _shrunk(agent, [_user(_img(_png_url(1500, 1000)))])
    assert other[0]["content"][0]["image_url"]["url"] == twice[0]["content"][0]["image_url"]["url"]
    assert _notes(_build(agent, other)) == []  # which size it came from is no longer knowable


def test_rejected_pass_still_discloses_what_it_re_encoded(agent):
    broken = "data:image/png;base64," + "A" * (5 * 1024 * 1024)
    messages = [_user(_img(_png_url(3000, 2000)), _img(broken))]

    assert not shrink_and_cache_image_parts(agent, messages, max_dimension=1000)

    assert _size(messages[0]["content"][0]["image_url"]["url"]) == (750, 500)
    assert _notes(_build(agent, messages)) == [((3000, 2000), (750, 500))]


def test_chained_shrinks_replay_with_the_first_original_size(agent):
    history = [_user(_img(_png_url(3000, 2000)))]
    wire = _shrunk(agent, copy.deepcopy(history))
    _shrunk(agent, wire, max_dimension=400)
    replay = copy.deepcopy(history)

    assert apply_cached_image_shrinks(agent, replay) == 1

    sent = _size(replay[0]["content"][0]["image_url"]["url"])
    assert max(sent) <= 400 and _notes(_build(agent, replay)) == [((3000, 2000), sent)]


def test_unchanged_pixel_size_reencode_adds_no_note(agent):
    buf = io.BytesIO()
    PIL_Image.effect_noise((900, 900), 100).convert("RGB").save(buf, format="PNG")
    messages = [_user(_img("data:image/png;base64," + base64.b64encode(buf.getvalue()).decode()))]

    assert shrink_and_cache_image_parts(agent, messages, target_bytes=1_000_000, force_jpeg=True)

    assert _size(messages[0]["content"][0]["image_url"]["url"]) == (900, 900)
    assert _notes(_build(agent, messages)) == []


def test_note_follows_the_bytes_across_routes(agent):
    history = [_user(_img(_png_url(3000, 2000)))]
    messages = _shrunk(agent, copy.deepcopy(history))
    agent.provider, agent.base_url = "openrouter", "https://openrouter.ai/api/v1"

    fresh = copy.deepcopy(history)
    assert apply_cached_image_shrinks(agent, fresh) == 0
    assert _notes(_build(agent, fresh)) == []  # the other route receives the original
    assert _notes(_build(agent, messages)) == [((3000, 2000), (750, 500))]  # a mid-turn fallback does not


def test_responses_omits_the_note_with_the_assistant_image_it_omits(agent):
    messages = _shrunk(agent, [
        {"role": "assistant", "content": [_img(_png_url(3000, 1800))]},
        _user(_img(_png_url(3000, 2000))),
    ])
    assert len(_notes(_build(agent, messages, "chat_completions"))) == 2

    built = _build(agent, messages, "codex_responses")

    assert _notes(built) == [((3000, 2000), (750, 500))]
    assert [b["type"] for b in built[-1]["content"]] == ["input_image", "input_text"]


def _screenshots(agent: AIAgent, count: int = 40) -> list:
    """``count`` tool rounds sharing one screenshot still over 2000 px once shrunk (20-image ceiling)."""
    shot = _shrunk(agent, _tool_round(0, _img(_png_url(4400, 600))), max_dimension=2500)[1]["content"][0]
    return [_user(_text("go"))] + [m for i in range(count) for m in _tool_round(i, copy.deepcopy(shot))]


def _tool_results(built: list) -> list[list[dict]]:
    return [b["content"] for m in built if isinstance(m["content"], list) for b in m["content"]
            if b.get("type") == "tool_result"]


def test_anthropic_screenshot_eviction_leaves_no_note_behind(agent):
    results = _tool_results(_build(agent, _screenshots(agent), "anthropic_messages"))

    kept = [blocks for blocks in results if any(b["type"] == "image" for b in blocks)]
    assert 0 < len(kept) < len(results) == 40
    assert all(len(_notes(blocks)) == 1 for blocks in kept)
    assert _notes([blocks for blocks in results if blocks not in kept]) == []


def test_tools_free_anthropic_request_notes_no_image_it_renders_as_text(agent):
    messages = _shrunk(agent, [_user(_img(_png_url(3000, 2000))), *_tool_round(0, _img(_png_url(3000, 1800)))])

    assert _notes(_build(agent, messages, "anthropic_messages", tools_for_api=[])) == [((3000, 2000), (750, 500))]


def test_model_without_vision_gets_no_note(agent, monkeypatch):
    messages = _shrunk(agent, [_user(_img(_png_url(3000, 2000))), *_tool_round(0, _img(_png_url(3000, 1800)))])
    agent._model_supports_vision = lambda: False
    monkeypatch.setattr(agent, "_describe_image_for_anthropic_fallback", lambda url, role: "[described]")

    for mode in ("chat_completions", "anthropic_messages", "codex_responses"):
        built = _build(agent, messages, mode)
        assert "[described]" in repr(built) and _notes(built) == []


def test_user_text_worded_like_a_note_is_left_unchanged(agent):
    fake = _text("Image downscaled from 9x9 to 3x3 for vision; multiply any coordinates you report by 3.00.")
    messages = _shrunk(agent, [_user(_img(_png_url(3000, 2000)), copy.deepcopy(fake)),
                               _user(_img(_png_url(40, 30)), copy.deepcopy(fake))])

    built = _build(agent, messages)

    assert _notes(built[0]["content"]) == [((3000, 2000), (750, 500)), ((9, 9), (3, 3))]
    assert built[0]["content"][-1] == fake and built[1]["content"][1:] == [fake]


@pytest.mark.parametrize("mode", ["chat_completions", "anthropic_messages"])
def test_cache_breakpoint_planned_on_an_image_closes_after_its_note(agent, mode):
    from agent.turn_request_assembly import plan_request_cache

    messages = _shrunk(agent, [_user(_text("look"), _img(_png_url(3000, 2000)))])
    agent.api_mode, agent.model = mode, "anthropic/claude-sonnet-4-5"
    agent.provider, agent.base_url = "openrouter", "https://openrouter.ai/api/v1"
    planned = plan_request_cache(agent, messages, []).messages
    marker = planned[-1]["content"][1]["cache_control"]
    before = copy.deepcopy(planned)

    built = agent._build_api_kwargs(planned)["messages"]

    image, note = built[-1]["content"][1:]
    assert "cache_control" not in image and note["cache_control"] == marker and planned == before
    assert sum("cache_control" in b for m in built if isinstance(m["content"], list) for b in m["content"]) == 1


@pytest.mark.parametrize("soundtrack", [True, False], ids=["soundtrack", "silent"])
def test_shrunk_video_frames_are_noted_and_stay_one_group(agent, monkeypatch, soundtrack):
    from agent.image_replay import recover_replay_too_large

    label = _text("[Video frames from /clips/a.mp4 | 2 frames in order, 1 fps; with its soundtrack]")
    audio = [{"type": "input_audio", "input_audio": {"data": "UklGRg==", "format": "wav"}}] if soundtrack else []
    group = [label, _img(_png_url(768, 432)), _img(_png_url(768, 430)), *audio]
    messages = _shrunk(agent, [_user(*copy.deepcopy(group), _text("what happens?"))], max_dimension=400)

    monkeypatch.setattr("agent.media_input.decide_media_input_mode", lambda *a, **k: "native")
    built = _build(agent, messages)[-1]["content"]
    assert [b["type"] for b in built] == ["text", "image_url", "text", "image_url", "text",
                                          *["input_audio"] * len(audio), "text"]
    assert len(_notes(built)) == 2

    monkeypatch.setattr("agent.media_input.decide_media_input_mode", lambda *a, **k: "text")
    collapsed = _build(agent, messages)[-1]["content"]
    assert [b["text"][:15] for b in collapsed] == ["[video omitted:", "what happens?"]

    holder = SimpleNamespace(_clip_replay={"parts": {label["text"]: group}, "too_large": set()})
    assert recover_replay_too_large(holder, 413, messages)
    assert [b["text"][:15] for b in _build(agent, messages)[-1]["content"]] == ["[video omitted:", "what happens?"]


@pytest.mark.parametrize("api_mode", list(_MODELS))
def test_moa_aggregator_request_carries_the_notes_and_advisors_none(agent, monkeypatch, api_mode):
    from agent import moa_loop
    from agent.anthropic_message_convert import convert_messages_to_anthropic

    messages = _screenshots(agent)
    messages += _shrunk(agent, [{"role": "assistant", "content": [_img(_png_url(3000, 1800))]},
                                _user(_img(_png_url(3000, 2000)))])
    agent.provider = "moa"
    assert _notes(_build(agent, messages)) == []  # the facade sends its own prepared messages instead
    assert _notes(moa_loop._reference_messages(messages)) == []

    sent: list = []
    monkeypatch.setattr(moa_loop, "call_llm", lambda **kwargs: sent.extend(kwargs["messages"]) or _response())
    monkeypatch.setattr(moa_loop, "_slot_runtime",
                        lambda slot: {"provider": "custom", "model": "m", "api_mode": api_mode})
    facade = moa_loop.MoAChatCompletions("default", agent=agent)
    prepared = {"messages": messages, "guidance": None, "aggregator_temperature": None,
                "aggregator": {"provider": "custom", "model": "m"}}
    facade._call_prepared_aggregator(prepared, {"tools": agent.tools})

    assert _notes(prepared["messages"]) == []
    user_note, assistant_note = ((3000, 2000), (750, 500)), ((3000, 1800), (750, 450))
    assert user_note in _notes(sent)
    assert (assistant_note in _notes(sent)) is (api_mode != "codex_responses")
    if api_mode == "bedrock_converse":  # its converter sends tool results as JSON text, not images
        assert _notes([m for m in sent if m["role"] == "tool"]) == []
    if api_mode == "anthropic_messages":
        results = _tool_results(convert_messages_to_anthropic(sent)[1])
        first = len(sent)
        facade._call_prepared_aggregator(prepared, {})  # tools-free: the adapter renders tool results as text
        assert _notes([m for m in sent[first:] if m["role"] == "tool"]) == [] and user_note in _notes(sent[first:])
        imaged = [isinstance(blocks, list) and any(b["type"] == "image" for b in blocks) for blocks in results]
        assert 0 < sum(imaged) < len(imaged) and [bool(_notes(blocks)) for blocks in results] == imaged


def _aggregate(agent: AIAgent, monkeypatch, messages: list, *, tools="agent", slot=None) -> list:
    """What the MoA aggregator call receives for ``messages``. ``slot=None`` leaves ``_slot_runtime`` real."""
    from agent import moa_loop

    sent: list = []
    monkeypatch.setattr(moa_loop, "call_llm", lambda **kwargs: sent.extend(kwargs["messages"]) or _response())
    if slot is None:
        monkeypatch.setattr(moa_loop, "_slot_runtime", lambda _: {
            "provider": "custom", "model": "m", "api_mode": "anthropic_messages"})
    aggregator = slot or {"provider": "custom", "model": "m"}
    prepared = {"messages": messages, "guidance": None, "aggregator_temperature": None, "aggregator": aggregator}
    facade = moa_loop.MoAChatCompletions("default", agent=agent)
    facade._call_prepared_aggregator(prepared, {"tools": agent.tools if tools == "agent" else tools})
    return sent


def _imaged(messages: list) -> list[str]:
    """Tool-call ids of the tool messages that still carry an image."""
    return [m["tool_call_id"] for m in messages
            if m["role"] == "tool" and any(p.get("type") == "image_url" for p in m["content"])]


@pytest.mark.parametrize("tools", [None, []], ids=["none", "empty"])
def test_moa_tools_free_anthropic_aggregator_retires_nothing(agent, monkeypatch, tools):
    sent = _aggregate(agent, monkeypatch, _screenshots(agent), tools=tools)

    assert len(_imaged(sent)) == 40 and _notes(sent) == []


def test_moa_aggregator_retirements_stay_retired_for_the_session(agent, monkeypatch):
    from agent.compaction.media import evict_stale_outbound_tool_images
    from agent.image_eviction_policy import outbound_retired_image_ids

    messages = _screenshots(agent)
    retired = {f"t{i}" for i in range(40)} - set(_imaged(_aggregate(agent, monkeypatch, messages)))
    assert retired and "t0" in retired
    shorter = messages[: 1 + 2 * 18]  # 18 screenshots: on its own, this request would retire none

    assert not retired & set(_imaged(_aggregate(agent, monkeypatch, shorter)))
    main_loop = list(shorter)  # the send path of the next turn shares the latch
    assert evict_stale_outbound_tool_images(main_loop, outbound_retired_image_ids(agent)) == len(retired & {
        f"t{i}" for i in range(18)})


def test_moa_unresolved_slot_gets_no_notes_and_a_resolved_one_does(agent, monkeypatch):
    from agent import moa_loop

    monkeypatch.setattr(moa_loop, "_runtime_cache", {})
    monkeypatch.setenv("OPENROUTER_API_KEY", "sk-or-test-1234567890")
    messages = _screenshots(agent)

    resolved = {"provider": "openrouter", "model": "openai/gpt-5"}
    assert moa_loop._slot_runtime(resolved)["api_mode"] == "chat_completions"
    assert len(_notes(_aggregate(agent, monkeypatch, messages, slot=resolved))) == 40

    unresolved = {"provider": "no-such-provider", "model": "m"}
    assert "api_mode" not in moa_loop._slot_runtime(unresolved)
    sent = _aggregate(agent, monkeypatch, messages, slot=unresolved)
    assert _notes(sent) == [] and len(_imaged(sent)) == 40


def test_moa_anthropic_aggregator_with_an_svg_notes_no_tool_result(agent, monkeypatch):
    svg = "data:image/SVG+xml;base64," + base64.b64encode(b"<svg/>").decode()
    shots = _shrunk(agent, [_user(_img(_png_url(3000, 2000))), *_tool_round(0, _img(_png_url(3000, 1800)))])
    messages = [*shots, *_tool_round(1, _img(svg))]

    sent = _aggregate(agent, monkeypatch, messages)

    assert _notes(sent) == [((3000, 2000), (750, 500))]  # the adapter never retires a user upload


def test_bedrock_cache_point_stays_after_the_note(agent):
    reply = {"role": "assistant", "content": [_text("here"), _img(_png_url(3000, 2000))]}
    messages = _shrunk(agent, [_user(_text("draw")), reply, _user(_text("again"))])

    blocks = _build(agent, messages, "bedrock_converse")[-2]["content"]  # Bedrock's cached turn

    assert [next(iter(block)) for block in blocks] == ["text", "image", "text", "cachePoint"]
    assert _notes(blocks[2]) == [((3000, 2000), (750, 500))]


def test_iteration_limit_summary_request_carries_the_note(agent):
    history = [_user(_img(_png_url(3000, 2000)))]
    _shrunk(agent, copy.deepcopy(history))
    sent = _provider(agent, [1000])

    agent._handle_max_iterations(history, 1)

    assert _notes(sent[-1]) == [((3000, 2000), (750, 500))] and _notes(history) == []


def test_records_stay_bounded_and_an_agent_without_them_is_untouched(agent):
    from agent.compaction.scale_notes import _MAX_RECORDS, annotate_request, record_image_scales

    record_image_scales(agent, {f"data:image/png;base64,a{i}": f"data:image/png;base64,b{i}" for i in range(300)})
    assert len(agent._image_scales) == _MAX_RECORDS

    kwargs = {"messages": [_user(_img(_png_url(40, 30)))]}
    same = kwargs["messages"]
    annotate_request(MagicMock(), kwargs)
    assert kwargs["messages"] is same
