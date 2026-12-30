import pytest

from reach_copilot.knowledge import Block, text_blocks
from reach_copilot.knowledge.blocks import clean_text


@pytest.mark.parametrize(
    ("raw", "clean"),
    [
        ("a\r\nb\rc\u2028d", "a\nb\nc\nd"),
        ("one\n\n\n\n two \t  words ", "one\n\n two words"),
        ("nul\0 bell\x07 soft\u00adhyphen \u200bgap\ufeff", "nul bell softhyphen gap"),
        ("safe\u202etxt.exe\u202c", "safetxt.exe"),
        ("hidden\U000e0041\U000e0042", "hidden"),
        ("cafe\u0301", "café"),
        ("e\ufb03cient \ufb01le", "efficient file"),
        ("10 m² ½ ™", "10 m² ½ ™"),
        ("\ud83d\ude00 \ud800", "😀 \ufffd"),
        ("👩‍💻 👍🏽 ❤️", "👩‍💻 👍🏽 ❤️"),
        ("می‌خواهم", "می‌خواهم"),
        (" " * 50 + "deep", " " * 8 + "deep"),
        ("", ""),
    ],
)
def test_clean_text(raw, clean):
    assert clean_text(raw) == clean
    assert clean_text(clean) == clean


def test_markdown_blocks():
    text = """Intro

Title
=====
# Plans ##
Pay monthly.
Or yearly.

- one
  - two

```
# a comment, not a heading

done
```
#hashtag"""

    assert text_blocks(text) == [
        Block("Intro"),
        Block("Title", is_heading=True),
        Block("Plans", is_heading=True),
        Block("Pay monthly.\nOr yearly."),
        Block("- one\n  - two"),
        Block("```\n# a comment, not a heading\n\ndone\n```\n#hashtag"),
    ]
