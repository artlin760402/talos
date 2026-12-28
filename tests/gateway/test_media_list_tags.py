"""One ``MEDIA:`` keyword listing several files delivers every file, and nothing that is not a list changes."""

import os

import pytest

from gateway.platforms.base import BasePlatformAdapter


@pytest.fixture
def files(tmp_path):
    paths = []
    for name in ("first image.png", "it's.png", "a.png", "b.log"):
        (tmp_path / name).write_bytes(b"x")
        paths.append(str(tmp_path / name))
    return paths


def _extract(text):
    media, cleaned = BasePlatformAdapter.extract_media(text)
    return [os.path.basename(path) for path, _voice in media], cleaned


def test_every_listed_file_is_delivered_and_none_is_left_as_text(files):
    spaced, quote, a, log = files
    for text, names, rest in (
        (f'Done: MEDIA:"{spaced}" "{a}"', ["first image.png", "a.png"], "Done:"),
        (f'MEDIA:"{spaced}", "{quote}" and that is all', ["first image.png", "it's.png"], "and that is all"),
        (f'MEDIA:["{a}", "{spaced}"]', ["a.png", "first image.png"], ""),
        (f"MEDIA:`{a}` `{spaced}`", ["a.png", "first image.png"], ""),
        (f"MEDIA:{a}, {log}", ["a.png", "b.log"], ""),
        (f"MEDIA:{a}, {log}!", ["a.png", "b.log"], "!"),
        (f'MEDIA:"{a}" "{spaced}"?', ["a.png", "first image.png"], "?"),
        (f"MEDIA:{a}, {log}. Enjoy", ["a.png", "b.log"], "Enjoy"),
    ):
        got, cleaned = _extract(text)
        assert (sorted(got), cleaned) == (sorted(names), rest), text
        assert BasePlatformAdapter.strip_media_directives_for_display(text).strip() == rest


def test_text_that_is_not_a_list_reads_as_one_path(files):
    spaced, _quote, a, log = files
    assert _extract(f"MEDIA:{spaced}") == (["first image.png"], "")
    assert _extract(f"MEDIA:{a} /help shows more") == (["a.png"], "/help shows more")
    assert _extract(f'MEDIA:"{a}" "the chart"') == (["a.png"], '"the chart"')
    for quoted in (a, f'"{a}"', f"'{a}'"):  # a path in inline code is text, not a second file
        assert _extract(f"MEDIA:{quoted} `{log}`") == (["a.png"], f"`{log}`")
    assert _extract(f"MEDIA:{a}, {log} has the details") == (["a.png"], f", {log} has the details")
    for stored in (f"['{a}', '{log}']", f"[`{a}`, `{log}`]", f'[\\"{a}\\", \\"{log}\\"]'):  # an old tool result
        assert _extract(f'{{"result": "MEDIA:{stored}"}}') == ([], f'{{"result": "MEDIA:{stored}"}}')
    example = f'```\nMEDIA:["{a}", "{spaced}"]\n```'
    assert _extract(f"{example}\nMEDIA:{a}") == (["a.png"], example)
