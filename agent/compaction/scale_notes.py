"""Original-size disclosure for images that a provider limit made Hermes re-encode.

``vision_analyze`` tells the model how to map coordinates back when it downscales an image. The retry and
replay shrinkers (``agent.compaction.media``) re-encode the request's copy of an image instead, so the
sizes are recorded here on the agent, keyed by the re-encoded bytes, and the note is added to each BUILT
request. ``api_messages`` never holds a note: code that copies, rebuilds or strips messages needs to know
nothing about one, and an image that an adapter or eviction pass drops on the way out gets none.
"""

from __future__ import annotations

import base64
import hashlib
from collections import OrderedDict
from typing import Any, Optional

_Dims = tuple[int, int]
_Records = OrderedDict[str, tuple[Optional[_Dims], Optional[_Dims]]]  # key -> (original, re-encoded)

_MAX_RECORDS = 256  # a digest and two sizes each: no image bytes are retained
_CONTAINER_KEYS = ("content", "output")  # where the wire formats nest image blocks


def _data_url_payload(url: Any) -> Optional[str]:
    return url.partition(",")[2] if isinstance(url, str) and url.startswith("data:") else None


def _payload_key(payload: str) -> str:
    return hashlib.sha256(payload.encode("ascii", "replace")).hexdigest()


def _image_payload(block: dict[str, Any]) -> Optional[str]:
    """Base64 payload of an inline image block in any wire format, else None."""
    kind = block.get("type")
    if kind in ("image_url", "input_image"):  # Chat Completions, Responses
        value = block.get("image_url")
        return _data_url_payload(value.get("url") if isinstance(value, dict) else value)
    if kind == "image":  # Anthropic Messages
        source = block.get("source")
        if not isinstance(source, dict):
            return None
        data = source.get("data")
        return data if isinstance(data, str) else _data_url_payload(source.get("url"))
    image = block.get("image")  # Bedrock Converse holds raw bytes
    source = image.get("source") if isinstance(image, dict) else None
    raw = source.get("bytes") if isinstance(source, dict) else None
    return base64.b64encode(raw).decode("ascii") if isinstance(raw, bytes) else None


def _records(agent: Any) -> Optional[_Records]:
    records = getattr(agent, "_image_scales", None)
    return records if isinstance(records, OrderedDict) else None


def record_image_scales(agent: Any, replacements: dict[str, str]) -> None:
    """Remember the pixel sizes behind each re-encoded data URL (``{source url: new url}``). A chained
    shrink keeps the first original size."""
    if not replacements:
        return
    from agent.compaction.media import _decode_pixels

    records = _records(agent)
    if records is None:
        records = agent._image_scales = OrderedDict()
    for source_url, new_url in replacements.items():
        source_payload, new_payload = _data_url_payload(source_url), _data_url_payload(new_url)
        if source_payload is None or new_payload is None:
            continue
        earlier = records.get(_payload_key(source_payload))
        original = earlier[0] if earlier else _decode_pixels(source_url)
        key = _payload_key(new_payload)
        if (known := records.get(key)) and known[0] != original:
            original = None  # two source sizes produced identical bytes: they cannot be told apart
        records[key] = (original, _decode_pixels(new_url))
        records.move_to_end(key)
    while len(records) > _MAX_RECORDS:
        records.popitem(last=False)


def _note_text(records: _Records, block: Any) -> Optional[str]:
    """The disclosure for ``block``; None unless it is a recorded image whose pixel size changed."""
    payload = _image_payload(block) if isinstance(block, dict) else None
    if payload is None:
        return None
    key = _payload_key(payload)
    original, encoded = records.get(key, (None, None))
    if not original or not encoded or original == encoded:
        return None
    records.move_to_end(key)
    from tools.vision_tools import _build_scale_note

    (ow, oh), (nw, nh) = original, encoded
    return _build_scale_note({"orig_width": ow, "orig_height": oh, "new_width": nw, "new_height": nh}, None)


def _with_note(block: dict[str, Any], text: str) -> list[dict[str, Any]]:
    """``[block, note]`` in the block's own wire format."""
    kind = block.get("type")
    if kind is None:  # Bedrock Converse, whose cache point is a block of its own
        return [block, {"text": text}]
    note = {"type": "input_text" if kind == "input_image" else "text", "text": text}
    if "cache_control" in block:  # a breakpoint that closed on the image now closes after its note
        note["cache_control"] = block["cache_control"]
        block = {k: v for k, v in block.items() if k != "cache_control"}
    return [block, note]


def _annotated(node: Any, records: _Records, skip_roles: frozenset[str]) -> Any:
    """``node`` with a note after each recorded image; copy-on-write, the same object when unchanged."""
    if isinstance(node, dict):
        if node.get("role") in skip_roles:
            return node
        changed = {
            key: new for key in _CONTAINER_KEYS
            if isinstance(node.get(key), (dict, list))
            and (new := _annotated(node[key], records, skip_roles)) is not node[key]
        }
        return {**node, **changed} if changed else node
    if not isinstance(node, list):
        return node
    out: list[Any] = []
    for item in node:
        new_item = _annotated(item, records, skip_roles) if isinstance(item, dict) else item
        text = _note_text(records, new_item)
        out.extend(_with_note(new_item, text) if text else [new_item])
    unchanged = len(out) == len(node) and all(a is b for a, b in zip(out, node))
    return node if unchanged else out


def annotate_request(agent: Any, api_kwargs: dict[str, Any]) -> dict[str, Any]:
    """Add the notes to a built request and return it. Its message lists may alias the caller's, so they are
    replaced, never edited. The MoA facade's request is left alone: it notes its own aggregator request."""
    records = _records(agent)
    if records and getattr(agent, "provider", None) != "moa":
        for key in ("messages", "input"):  # Chat Completions / Anthropic / Bedrock, Responses
            if isinstance(api_kwargs.get(key), list):
                api_kwargs[key] = _annotated(api_kwargs[key], records, frozenset())
    return api_kwargs


def annotate_for_adapter(agent: Any, messages: list[Any], *, api_mode: str, tools: Any) -> list[Any]:
    """Notes for a request an auxiliary adapter has yet to build (the MoA aggregator), leaving out the
    images that adapter will not send as images: Responses replaces assistant ones, Bedrock and a
    tools-free Anthropic request render tool results as text, and Anthropic retires old screenshots.
    An empty ``api_mode`` means the slot's provider did not resolve, so the adapter is unknown: no notes."""
    records = _records(agent)
    if not records or not api_mode:
        return messages
    skip_roles: set[str] = {"assistant"} if api_mode == "codex_responses" else set()
    if api_mode == "bedrock_converse" or (api_mode == "anthropic_messages" and not tools):
        skip_roles.add("tool")
    elif api_mode == "anthropic_messages":
        from agent.compaction.media import _image_payload as image_sources, evict_stale_outbound_tool_images
        from agent.image_eviction_policy import outbound_retired_image_ids

        messages = list(messages)
        # The adapter's own policy, applied first and latched like the main loop's send path.
        evict_stale_outbound_tool_images(messages, outbound_retired_image_ids(agent))
        # The adapter rasterises SVG after that estimate, so it may retire more than was retired here.
        if any(url[:14].lower() == "data:image/svg" for msg in messages for url in image_sources(msg)):
            skip_roles.add("tool")
    return _annotated(messages, records, frozenset(skip_roles))
