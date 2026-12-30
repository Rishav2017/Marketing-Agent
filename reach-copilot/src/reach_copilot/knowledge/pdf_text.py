"""Reads one PDF page, and puts text that was drawn late back in its place.

pypdf returns text in the order it was drawn. Many programs draw the links of a page after
everything else, so "as defined in [RFC3986]." reads "as defined in ." with "[RFC3986]" far below.

A late piece of text moves only when it fits next to text that was drawn earlier on the same
baseline: in a gap, or right at the end or start of a line. Everything else keeps pypdf's order.
When in doubt, for example with rotated or right-to-left text, nothing moves.
"""

import math
import unicodedata
from bisect import bisect_left, insort
from dataclasses import dataclass, field, replace
from typing import Any

from pypdf import PageObject
from pypdf.errors import LimitReachedError
from pypdf.generic import DictionaryObject, StreamObject
from pypdf.generic._font import Font  # not public, but the only source of character widths

# All distances are in multiples of the font size.
SAME_BASELINE = 0.1
OVERLAP = 0.15  # neighbouring letters may overlap this much
WORD_GAP = 0.12  # a wider gap is a space
CLOSE = 0.6  # the widest gap to a neighbour in the same sentence
NEXT_LINE = 1.8  # the most distance between two lines of one paragraph or column

NEARBY = 10  # letters of a neighbour to look at
MAX_ON_BASELINE = 2_000  # far more than any real line, and keeps the work bounded
MAX_JOINED = 1_000  # letters shown one by one that become one run
MAX_CACHED_FONTS = 100

TEXT_OPERATORS = (b"Tj", b"TJ", b"'", b'"')
MOVES = (b"BT", b"Td", b"TD", b"Tm", b"T*", b"'", b'"')
# What unexpected operands in a damaged file can cause here.
BAD_OPERANDS = (ArithmeticError, AttributeError, LookupError, TypeError, ValueError)

Matrix = tuple[float, float, float, float, float, float]
IDENTITY: Matrix = (1, 0, 0, 1, 0, 0)


def page_text(page: PageObject, fonts: "FontCache") -> str:
    recorder = Recorder(page, fonts)
    try:
        text = page.extract_text(
            visitor_operand_before=recorder.before, visitor_operand_after=recorder.after
        )
    except LimitReachedError:
        # With visitors, pypdf also parses drawings without text, which can be huge.
        return page.extract_text()
    if recorder.failed or has_right_to_left(text) or not split_text(text, recorder.runs):
        return text
    return Page(recorder.runs).text_in_place() if recorder.runs else text


def has_right_to_left(text: str) -> bool:
    return not text.isascii() and any(unicodedata.bidirectional(c) in ("R", "AL") for c in text)


def has_marks(text: str) -> bool:
    """In Hindi and other scripts, a vowel sign can stand left of the letter it follows."""
    return not text.isascii() and any(unicodedata.category(c).startswith("M") for c in text)


@dataclass(eq=False, slots=True)
class Run:
    """Text shown in one go, from its first to its last visible letter."""

    text: str
    left: float
    right: float
    y: float
    size: float  # 0 when the text is not upright, so its place is not used
    space: str = ""  # what stands before it in the text of the page
    line: int = 0  # the line of pypdf's text it is on
    baseline: int = -1
    previous: "Run | None" = None
    next: "Run | None" = None

    @property
    def starts_line(self) -> bool:
        return self.previous is None or "\n" in self.space

    @property
    def ends_line(self) -> bool:
        return self.next is None or "\n" in self.next.space


# Recording where text is drawn


class FontCache:
    """The fonts of one document, each read once."""

    def __init__(self) -> None:
        self._fonts: dict[int, tuple[DictionaryObject, Font]] = {}

    def get(self, resource: DictionaryObject) -> Font:
        # Keeping the resource keeps its id from being used again.
        if id(resource) not in self._fonts:
            if len(self._fonts) >= MAX_CACHED_FONTS:
                self._fonts.clear()
            self._fonts[id(resource)] = (resource, Font.from_font_resource(resource))
        return self._fonts[id(resource)][1]


@dataclass(frozen=True, slots=True)
class TextState:
    font: Font | None = None
    size: float = 12.0
    letter_spacing: float = 0.0
    word_spacing: float = 0.0
    scale: float = 1.0


@dataclass(slots=True)
class Canvas:
    """The page, or a form drawn on it, which has its own coordinates and fonts."""

    resources: Any
    matrix: Matrix
    state: TextState = field(default_factory=TextState)
    saved: list[TextState] = field(default_factory=list)
    pen: float = 0.0  # how far text has moved since the last positioning operator


class Recorder:
    """Follows pypdf through a page and notes every run of text with its place."""

    def __init__(self, page: PageObject, fonts: FontCache) -> None:
        self.runs: list[Run] = []
        self.failed = False
        self._fonts = fonts
        self._canvases = [Canvas(resources_of(page), IDENTITY)]

    def before(self, operator: bytes, operands: Any, cm: Any, tm: Any) -> None:
        if operator != b"Do" or self.failed:
            return
        try:
            canvas = self._canvases[-1]
            form = canvas.resources["/XObject"][operands[0]]
            is_form = isinstance(form, StreamObject) and str(form["/Subtype"]) == "/Form"
            matrix = multiply(form.get("/Matrix", IDENTITY), cm) if is_form else IDENTITY
            resources = resources_of(form) if is_form else None
            self._canvases.append(Canvas(resources, multiply(matrix, canvas.matrix)))
        except BAD_OPERANDS:
            self.failed = True

    def after(self, operator: bytes, operands: Any, cm: Any, tm: Any) -> None:
        if self.failed:
            return
        try:
            if operator == b"Do":
                self._canvases.pop()
            else:
                self._follow(operator, operands, cm, tm)
        except BAD_OPERANDS:
            self.failed = True

    def _follow(self, operator: bytes, operands: Any, cm: Any, tm: Any) -> None:
        canvas = self._canvases[-1]
        state = canvas.state
        if operator in MOVES:
            canvas.pen = 0.0
        if operator == b"q":
            canvas.saved.append(state)
        elif operator == b"Q":
            canvas.state = canvas.saved.pop() if canvas.saved else state
        elif operator == b"Tf":
            font = self._fonts.get(canvas.resources["/Font"][operands[0]])
            canvas.state = replace(state, font=font, size=float(operands[1]))
        elif operator == b"Tc":
            canvas.state = replace(state, letter_spacing=float(operands[0]))
        elif operator == b"Tw":
            canvas.state = replace(state, word_spacing=float(operands[0]))
        elif operator == b"Tz":
            canvas.state = replace(state, scale=float(operands[0]) / 100)
        elif operator in TEXT_OPERATORS:
            if operator == b'"':
                word, letter = float(operands[0]), float(operands[1])
                canvas.state = replace(state, word_spacing=word, letter_spacing=letter)
            shown = operands[0] if operator == b"TJ" else [operands[-1]]
            self._show(shown, canvas, multiply(multiply(tm, cm), canvas.matrix))

    def _show(self, shown: Any, canvas: Canvas, place: Matrix) -> None:
        state = canvas.state
        font = state.font
        if font is None:
            raise ValueError("Text without a font")
        a, b, _, d, x, y = place
        size = state.size * abs(d)
        upright = a > 0 and abs(b) < a / 1000 and size > 0 and state.scale > 0
        if not upright or not all(map(math.isfinite, (*place, size))) or is_vertical(font):
            size = 0

        def advance(codes: str) -> float:
            return (
                font.get_advance(
                    codes,
                    font_size=state.size,
                    character_spacing=state.letter_spacing,
                    word_spacing=state.word_spacing,
                    horizontal_scaling=state.scale,
                )
                / 1000
            )

        last: Run | None = None  # the run that a kerned letter may continue
        for part in shown:
            if isinstance(part, int | float):
                canvas.pen -= float(part) / 1000 * state.size * state.scale
                continue
            codes = font.decode(part)
            text = "".join(font.get_unicode_characters(codes))
            start = canvas.pen
            canvas.pen += advance(codes)
            visible = text.strip()
            if not visible:
                last = None
                continue
            before = len(text) - len(text.lstrip())
            after = len(text) - len(text.rstrip())
            left = x + a * (start + advance(codes[:before]))
            right = x + a * (canvas.pen - advance(codes[len(codes) - after :]))
            joins = last and not before and len(last.text) < MAX_JOINED
            if last and joins and left - last.right <= WORD_GAP * size:
                last.text += visible
                last.right = right
            else:
                last = Run(visible, left, right, y, size)
                self.runs.append(last)
            if after:
                last = None


def resources_of(owner: Any) -> Any:
    return owner.get_inherited("/Resources", DictionaryObject()).get_object()


def is_vertical(font: Font) -> bool:
    return isinstance(font.encoding, str) and font.encoding.endswith("V")


def multiply(m: Any, n: Any) -> Matrix:
    a, b, c, d, e, f = map(float, m)
    g, h, i, j, k, l = map(float, n)  # noqa: E741
    return (
        a * g + b * i,
        a * h + b * j,
        c * g + d * i,
        c * h + d * j,
        e * g + f * i + k,
        e * h + f * j + l,
    )


# Putting late text in its place


def split_text(text: str, runs: list[Run]) -> bool:
    """Give each run its part of pypdf's text. False if the two do not match."""
    places = [place for place, letter in enumerate(text) if not letter.isspace()]
    letters = "".join(text.split())
    position = end = line = 0
    for run in runs:
        wanted = "".join(run.text.split())
        if not letters.startswith(wanted, position):
            return False
        start = places[position]
        position += len(wanted)
        run.space = text[end:start]
        end = places[position - 1] + 1
        run.text = text[start:end]
        line += "\n" in run.space
        run.line = line
    return position == len(letters)


@dataclass(slots=True)
class Baseline:
    """The text placed so far on one baseline, from left to right."""

    first_line: int
    runs: list[Run] = field(default_factory=list)
    unclear: bool = False  # text drawn over other text, or too much of it, so nothing moves

    def neighbours(self, run: Run) -> tuple[Run | None, Run | None]:
        index = bisect_left(self.runs, run.left, key=lambda placed: placed.left)
        before = self.runs[index - 1] if index else None
        after = self.runs[index] if index < len(self.runs) else None
        return before, after

    def add(self, run: Run) -> None:
        if len(self.runs) == MAX_ON_BASELINE or not fits(*self.neighbours(run), run, run):
            self.unclear = True
        if self.unclear:
            return
        insort(self.runs, run, key=lambda placed: placed.left)


@dataclass(slots=True)
class Line:
    """How far a line of pypdf's text reaches."""

    left: float
    right: float
    y: float
    is_late: bool  # it stands beside text of an earlier line, or continues such a line


class Page:
    def __init__(self, runs: list[Run]) -> None:
        self._runs = runs
        for previous, run in zip(runs, runs[1:], strict=False):
            previous.next, run.previous = run, previous
        self._baselines = find_baselines(runs)
        self._lines: dict[int, Line] = {}
        for run in runs:
            if not run.size:
                continue
            is_late = self._baselines[run.baseline].first_line < run.line
            line = self._lines.setdefault(run.line, Line(run.left, run.right, run.y, is_late))
            line.left = min(line.left, run.left)
            line.right = max(line.right, run.right)
        for run in runs:
            above, line_of_run = self._lines.get(run.line - 1), self._lines.get(run.line)
            if run.size and above and line_of_run and above.is_late:
                aligned = abs(above.left - line_of_run.left) <= run.size
                line_of_run.is_late |= aligned and is_next_to(above, run)

    def text_in_place(self) -> str:
        index = 0
        while index < len(self._runs):
            run = self._runs[index]
            piece = [run]
            if run.size and not self._baselines[run.baseline].unclear:
                piece = self._place(index)
            for placed in piece:
                if placed.size:
                    self._baselines[placed.baseline].add(placed)
            index += len(piece)
        return joined(next(run for run in self._runs if run.previous is None))

    def _place(self, index: int) -> list[Run]:
        """Move the run and what belongs to it if it is late. Return the runs dealt with."""
        run = self._runs[index]
        before, after = self._baselines[run.baseline].neighbours(run)
        if before is None and after is None:
            return [run]
        if before is not None and before is run.previous:
            return [run]
        piece = self._piece(index, after)
        last = piece[-1]
        if not fits(before, after, run, last):
            return [run]
        near_before = before is not None and run.left - before.right <= CLOSE * run.size
        near_after = after is not None and after.left - last.right <= CLOSE * run.size
        if not near_before and not near_after:
            return [run]
        rest = self._rest_of_line(index, piece)
        if any(other.baseline != run.baseline for other in rest):
            return [run]  # it has a superscript or the like, which would stay behind
        beside = [before.text[-NEARBY:] if before else "", after.text[:NEARBY] if after else ""]
        if any(has_marks(text) for text in (*beside, *(other.text for other in piece))):
            return [run]
        # With the rest of its line in other places, it is not one line of many.
        in_column = not rest and self._in_column(piece)

        if before and after and before.next is after and not after.starts_line:
            if in_column and not (near_before and near_after):
                return [run]
            move(piece, before, after)
        elif in_column:
            return [run]
        elif before and near_before and before.ends_line:
            move(piece, before, None)
        elif after and near_after and after.starts_line:
            move(piece, None, after)
        else:
            return [run]
        # The next line may continue this one, as in a long link, and can now follow it.
        self._lines[run.line].is_late = False
        return piece

    def _piece(self, index: int, after: Run | None) -> list[Run]:
        """The run, and the rest of its line as far as it goes in the same place."""
        piece = [self._runs[index]]
        for place in range(index + 1, len(self._runs)):
            run, last = self._runs[place], piece[-1]
            if run.line != last.line or run.baseline != last.baseline or run.left < last.left:
                break
            if after and run.left >= after.left:
                break
            piece.append(run)
        return piece

    def _rest_of_line(self, index: int, piece: list[Run]) -> list[Run]:
        """What stands right before and after the piece on the same line of pypdf's text."""
        around = (
            self._runs[max(index - 1, 0) : index]
            + self._runs[index + len(piece) : index + len(piece) + 1]
        )
        return [run for run in around if run.line == piece[0].line]

    def _in_column(self, piece: list[Run]) -> bool:
        """Whether the text goes on right above or below, as in a column or a paragraph.

        Moving one line of it would tear it apart.
        """
        run, last = piece[0], piece[-1]
        above, below = self._lines.get(run.line - 1), self._lines.get(run.line + 1)
        return any(
            line is not None
            and is_next_to(line, run)
            and line.left < last.right
            and run.left < line.right
            for line in (above if above and above.is_late else None, below)
        )


def is_next_to(line: Line, run: Run) -> bool:
    return SAME_BASELINE * run.size < abs(line.y - run.y) <= NEXT_LINE * run.size


def find_baselines(runs: list[Run]) -> list[Baseline]:
    baselines: list[Baseline] = []
    last: Run | None = None
    for run in sorted((run for run in runs if run.size), key=lambda run: run.y):
        if last is None or run.y - last.y > SAME_BASELINE * min(run.size, last.size):
            baselines.append(Baseline(first_line=run.line))
        run.baseline = len(baselines) - 1
        baselines[-1].first_line = min(baselines[-1].first_line, run.line)
        last = run
    return baselines


def fits(before: Run | None, after: Run | None, first: Run, last: Run) -> bool:
    slack = OVERLAP * first.size
    return (before is None or before.right <= first.left + slack) and (
        after is None or last.right <= after.left + slack
    )


def move(piece: list[Run], before: Run | None, after: Run | None) -> None:
    """Take the piece out and put it back after `before`, or else in front of `after`."""
    first, last = piece[0], piece[-1]
    if first.previous:
        first.previous.next = last.next
    if last.next:
        last.next.previous = first.previous
        spaces = (first.space, last.next.space)
        last.next.space = max(spaces, key=lambda space: (space.count("\n"), len(space))) or " "

    if before:
        first.space = space_between(before, first)
        first.previous, last.next = before, before.next
    elif after:
        first.space = after.space.rstrip(" ")  # that space was part of the gap
        first.previous, last.next = after.previous, after
    if after:
        after.space = space_between(last, after)
    if first.previous:
        first.previous.next = first
    if last.next:
        last.next.previous = last


def space_between(before: Run, after: Run) -> str:
    return " " if after.left - before.right > WORD_GAP * min(before.size, after.size) else ""


def joined(first: Run) -> str:
    parts = []
    run: Run | None = first
    while run:
        parts += [run.space, run.text]
        run = run.next
    return "".join(parts)
