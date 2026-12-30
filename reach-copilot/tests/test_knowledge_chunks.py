import pytest

from reach_copilot.knowledge import Block, Chunk, chunk_blocks, text_blocks

PROSE = " ".join(f"Sentence number {number} says something useful." for number in range(200))


def split(text, **sizes):
    return [chunk.text for chunk in chunk_blocks([Block(text)], **sizes)]


def rebuild(chunks, overlap):
    """Join chunks again, dropping the part each one repeats from the text before it."""
    text = chunks[0]
    for chunk in chunks[1:]:
        shared = next(
            (size for size in range(overlap, 0, -1) if text.endswith(chunk[:size].rstrip())), 0
        )
        text += " " + chunk[shared:]
    return text


def test_small_sections_stay_whole():
    blocks = text_blocks(
        "Intro\n\n# Guide\n## Plans\nTwo plans.\n\nPay monthly.\n\n# Help\nAsk us."
    )

    assert chunk_blocks(blocks) == [
        Chunk("Intro", 0, None, None),
        Chunk("Guide\n\nPlans\n\nTwo plans.\n\nPay monthly.", 1, "Plans", None),
        Chunk("Help\n\nAsk us.", 2, "Help", None),
    ]


def test_long_section_keeps_its_heading():
    chunks = chunk_blocks([Block("Rules", is_heading=True), Block(PROSE)])

    assert len(chunks) > 1
    assert {chunk.heading for chunk in chunks} == {"Rules"}
    assert [chunk.order for chunk in chunks] == list(range(len(chunks)))


def test_a_chunk_never_covers_two_pages():
    chunks = chunk_blocks([Block("One", page=1), Block("More", page=1), Block("Two", page=2)])

    assert [(chunk.text, chunk.page) for chunk in chunks] == [("One\n\nMore", 1), ("Two", 2)]


def test_splits_after_paragraphs_first():
    paragraph = "x" * 40
    text = "\n\n".join([paragraph] * 4)

    assert split(text, target=100, maximum=120, overlap=0) == [f"{paragraph}\n\n{paragraph}"] * 2


def test_splits_after_sentences_and_repeats_a_little():
    chunks = split(PROSE)

    assert all(len(chunk) <= 1_600 for chunk in chunks)
    assert all(chunk.startswith("Sentence") and chunk.endswith("useful.") for chunk in chunks)
    for before, after in zip(chunks, chunks[1:], strict=False):
        assert after[:40] in before[-150:]


def test_splits_sentences_without_spaces():
    chunks = split("これは文です。" * 100, target=50, maximum=60, overlap=0)

    assert all(chunk.endswith("。") for chunk in chunks)
    assert "".join(chunks) == "これは文です。" * 100


@pytest.mark.parametrize(
    "text",
    [
        "".join(chr(0x4E00 + number) for number in range(10_000)),
        "".join(f"{number:05}" for number in range(3_000)),
        "👩‍💻" * 3_000,
        "é" * 5_000,
        "\u0301" * 5_000,
        "word " * 3_000,
        ". " * 5_000,
        "row | 1\n" * 2_000,
    ],
)
def test_maximum_is_never_exceeded_and_nothing_is_lost(text):
    chunks = split(text, overlap=0)

    assert all(0 < len(chunk) <= 1_600 for chunk in chunks)
    assert "".join("".join(chunks).split()) == "".join(text.split())
    assert all(0 < len(chunk) <= 1_600 for chunk in split(text))


def test_nothing_is_lost_between_overlapping_chunks():
    words = [f"w{number}" for number in range(5_000)]
    chunks = split(" ".join(words))

    assert rebuild(chunks, 150).split() == words


def test_emoji_are_not_cut_in_half():
    for chunk in split("👩‍💻" * 3_000):
        assert chunk.replace("👩‍💻", "") == ""


def test_very_long_heading_is_shortened_for_citations_only():
    heading = "Long " * 1_000
    chunks = chunk_blocks([Block(heading, is_heading=True)], overlap=0)

    assert len(chunks[0].heading) == 200
    assert " ".join(chunk.text for chunk in chunks).split() == heading.split()


def test_same_input_gives_the_same_chunks():
    assert chunk_blocks([Block(PROSE)]) == chunk_blocks([Block(PROSE)])


def test_no_blocks_give_no_chunks():
    assert chunk_blocks([]) == []


@pytest.mark.parametrize(
    "sizes", [{"overlap": 700}, {"overlap": -1}, {"target": 2_000}, {"target": 1, "overlap": 0}]
)
def test_impossible_sizes_are_refused(sizes):
    with pytest.raises(ValueError, match="Chunk sizes"):
        chunk_blocks([], **sizes)
