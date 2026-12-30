import struct
import subprocess
import urllib.request
from io import BytesIO
from zipfile import ZIP_BZIP2, ZipFile

import pytest
from docx import Document
from pypdf import PdfReader, PdfWriter
from pypdf.generic import (
    ArrayObject,
    DecodedStreamObject,
    DictionaryObject,
    NameObject,
    NumberObject,
)
from sample_files import (
    DOCUMENT,
    OLD_OFFICE,
    PNG,
    change_docx,
    docx_with_body,
    make_docx,
    make_drawn_pdf,
    make_pdf,
    make_pdf_bomb,
    make_zip,
    save,
    set_content,
)

from reach_copilot.knowledge import (
    Block,
    CorruptedFileError,
    EncryptedFileError,
    FileTooLargeError,
    FileType,
    NoReadableTextError,
    TypeMismatchError,
    UnsupportedTypeError,
    extract_file,
    limits,
)

PDF = make_pdf(["Hello from a PDF"])
DOCX = make_docx("Hello from Word")
HTML = b"<!DOCTYPE html><html><body><p>Hello from a page</p></body></html>"
WORLD = "Привет мир, こんにちは, नमस्ते, مرحبا 👩‍💻👍🏽"


def texts(data, name):
    return [block.text for block in extract_file(data, name).blocks]


@pytest.mark.parametrize(
    ("data", "name", "file_type"),
    [
        (PDF, "a.pdf", FileType.PDF),
        (DOCX, "a.docx", FileType.DOCX),
        (HTML, "a.html", FileType.HTML),
        (b"<h2>Part</h2><p>of a page</p>", "a.HTM", FileType.HTML),
        (b"Hello", "a.txt", FileType.TEXT),
        (b"# Hello", "notes.v2.md", FileType.TEXT),
        (b"The mark %PDF- starts a PDF, and <html> starts a page.", "a.txt", FileType.TEXT),
    ],
)
def test_type_is_found_from_content(data, name, file_type):
    assert extract_file(data, name).file_type is file_type


@pytest.mark.parametrize(
    ("data", "name"),
    [
        (PDF, "a.docx"),
        (PDF, "a.txt"),
        (DOCX, "a.pdf"),
        (HTML, "a.txt"),
        (HTML, "a.pdf"),
        (b"Just words", "a.html"),
        (b"Just words", "a.pdf"),
    ],
)
def test_name_must_agree_with_content(data, name):
    with pytest.raises(TypeMismatchError, match="Rename the file"):
        extract_file(data, name)


@pytest.mark.parametrize(
    ("data", "name"),
    [
        (PNG, "a.png"),
        (PNG, "a.pdf"),
        (PNG, "a.txt"),
        (OLD_OFFICE, "a.doc"),
        (make_zip({"readme.txt": "hi"}), "a.docx"),
        (make_zip({"[Content_Types].xml": "spreadsheetml.sheet.main+xml"}), "a.docx"),
        (b"{\\rtf1 hello}", "a.txt"),
        (b"<?xml version='1.0'?><feed/>", "a.txt"),
        (b"Hello", "a.csv"),
        (b"Hello", "no-extension"),
    ],
)
def test_unsupported_types(data, name):
    with pytest.raises(UnsupportedTypeError):
        extract_file(data, name)


@pytest.mark.parametrize("name", ["a.pdf", "a.docx", "a.html", "a.txt"])
def test_empty_file(name):
    for data in (b"", b" \n\t "):
        with pytest.raises(NoReadableTextError, match="empty"):
            extract_file(data, name)


@pytest.mark.parametrize(
    ("data", "name"),
    [
        (make_pdf([]), "scan.pdf"),
        (make_docx(), "a.docx"),
        (b"<html><script>let hidden</script></html>", "a.html"),
        ("\ufeff\u200b".encode(), "a.txt"),
    ],
)
def test_file_without_text(data, name):
    with pytest.raises(NoReadableTextError, match="no readable text"):
        extract_file(data, name)


def test_scanned_pdf_message_suggests_text_recognition():
    with pytest.raises(NoReadableTextError, match="OCR"):
        extract_file(make_pdf([]), "scan.pdf")


@pytest.mark.parametrize(
    ("data", "name"),
    [
        (b"%PDF-1.7\nnothing useful", "a.pdf"),
        (PDF[: len(PDF) // 3], "a.pdf"),
        (DOCX[: len(DOCX) // 2], "a.docx"),
        (docx_with_body("<w:p>"), "a.docx"),
        (change_docx(DOCX, {DOCUMENT: ""}), "a.docx"),
        (change_docx(DOCX, {"_rels/.rels": "<nonsense/>"}), "a.docx"),
        (change_docx(DOCX, {}, ZIP_BZIP2), "a.docx"),
    ],
)
def test_corrupted_files(data, name):
    with pytest.raises(CorruptedFileError):
        extract_file(data, name)


def test_file_size_limit():
    with pytest.raises(FileTooLargeError, match="20 MB"):
        extract_file(b"a" * (limits.MAX_FILE_BYTES + 1), "a.txt")


def test_text_length_limit():
    with pytest.raises(FileTooLargeError, match="characters of text"):
        extract_file(b"word " * (limits.MAX_TEXT_CHARACTERS // 5 + 1), "a.txt")


# PDF


def test_pdf_keeps_page_numbers():
    data = make_pdf(["First page", "second line"], [], ["Third page"])

    assert extract_file(data, "a.pdf").blocks == [
        Block("First page\nsecond line", page=1),
        Block("Third page", page=3),
    ]


def test_pdf_with_other_alphabets_and_emoji():
    assert texts(make_pdf(["Привет 你好 🎉"]), "a.pdf") == ["Привет 你好 🎉"]


def test_pdf_with_password():
    with pytest.raises(EncryptedFileError, match="password"):
        extract_file(make_pdf(["Secret"], password="letmein"), "a.pdf")


def test_pdf_that_only_restricts_editing_is_read():
    assert texts(make_pdf(["Read me"], owner_password="owner"), "a.pdf") == ["Read me"]


def test_pdf_page_limit():
    writer = PdfWriter()
    for _ in range(limits.MAX_PDF_PAGES + 1):
        writer.add_blank_page(width=10, height=10)

    with pytest.raises(FileTooLargeError, match="501 pages"):
        extract_file(save(writer), "a.pdf")


def test_pdf_bomb():
    data = make_pdf_bomb(limits.MAX_PDF_STREAM_BYTES + 1)
    assert len(data) < 100_000

    with pytest.raises(FileTooLargeError, match="too complex"):
        extract_file(data, "a.pdf")


def drawn_text(*drawn):
    [text] = texts(make_drawn_pdf(*drawn), "a.pdf")
    return text


def test_pdf_late_link_goes_back_into_its_gap():
    assert (
        drawn_text(
            (50, 700, "as defined in "),
            (188, 700, ". For example,"),  # after a gap for 9 letters
            (50, 686, "a browser."),
            (134, 700, "[RFC3986]"),
        )
        == "as defined in [RFC3986]. For example,\na browser."
    )


def test_pdf_late_links_go_back_to_both_ends_of_lines():
    assert (
        drawn_text(
            (50, 700, "Read the "),
            (104, 686, " before you start."),  # after a gap for 9 letters
            (50, 672, "Then call us."),
            (104, 700, "long"),
            (50, 686, "manual"),
            (86, 686, "[1]"),
        )
        == "Read the long\nmanual[1] before you start.\nThen call us."
    )


def test_pdf_late_link_drawn_on_the_same_line():
    assert (
        drawn_text((50, 700, "See "), (92, 700, "."), (74, 700, "FAQ"), (50, 672, "End"))
        == "See FAQ.\nEnd"
    )


def test_pdf_late_link_in_a_form():
    """Some programs draw links in a form, which has its own coordinates."""
    page = PdfReader(BytesIO(make_drawn_pdf((0, 0, "FAQ")))).pages[0]
    writer = PdfWriter(BytesIO(make_drawn_pdf((50, 700, "See "), (92, 700, "."), (50, 672, "End"))))
    form = DecodedStreamObject()
    form.set_data(page.get_contents().get_data())
    form[NameObject("/Type")] = NameObject("/XObject")
    form[NameObject("/Subtype")] = NameObject("/Form")
    form[NameObject("/BBox")] = ArrayObject([NumberObject(n) for n in (0, 0, 600, 800)])
    form[NameObject("/Matrix")] = ArrayObject([NumberObject(n) for n in (1, 0, 0, 1, 74, 0)])
    form[NameObject("/Resources")] = page["/Resources"].clone(writer)
    target = writer.pages[0]
    target["/Resources"][NameObject("/XObject")] = DictionaryObject(
        {NameObject("/X1"): writer._add_object(form)}
    )
    drawn = target.get_contents().get_data() + b" q 1 0 0 1 0 700 cm /X1 Do Q"
    set_content(writer, target, drawn)

    assert texts(save(writer), "a.pdf") == ["See FAQ.\nEnd"]


@pytest.mark.parametrize(
    ("drawn", "text"),
    [
        pytest.param(
            [(50, 700, "One two"), (50, 686, "three four."), (50, 660, "Five")],
            "One two\nthree four.\nFive",
            id="drawn in order",
        ),
        pytest.param(
            [
                (50, 700, "left one"),
                (50, 686, "left two"),
                (50, 672, "left three"),
                (130, 700, "right one"),
                (130, 686, "right two"),
                (130, 672, "right three"),
            ],
            "left one\nleft two\nleft three\nright one\nright two\nright three",
            id="two columns",
        ),
        pytest.param(
            [
                (50, 700, "A:"),
                (50, 672, "B:"),
                (66, 700, "first line of a paragraph"),
                (66, 686, "and its second line"),
                (66, 672, "and its third"),
            ],
            "A:\nB:\nfirst line of a paragraph\nand its second line\nand its third",
            id="paragraph close to a label",
        ),
        pytest.param(
            [(50, 700, "x"), (62, 700, "= 1"), (50, 660, "End"), (56, 704, "2")],
            "x = 1\nEnd\n2",
            id="late superscript",
        ),
        pytest.param(
            [(50, 700, "See "), (92, 700, "."), (50, 660, "End"), (74, 700, "a long link")],
            "See .\nEnd\na long link",
            id="too wide for the gap",
        ),
        pytest.param(
            [(56, 700, "\u0932"), (50, 700, "\u093f"), (62, 700, "\u090f")],
            "\u0932\u093f \u090f",
            id="Hindi vowel sign left of the letter it follows",
        ),
        pytest.param(
            [(50, 700, "See "), (92, 700, "."), (50, 660, "End"), (74, 700, "\u05d0\u05d1\u05d2")],
            "See .\nEnd\n\u05d2\u05d1\u05d0",
            id="right-to-left text",
        ),
    ],
)
def test_pdf_other_text_keeps_its_order(drawn, text):
    assert drawn_text(*drawn) == text


# Word


def test_docx_structure():
    document = Document()
    document.add_heading("Guide", 0)
    document.add_heading("Plans", 1)
    document.add_paragraph("Two plans.")
    document.add_paragraph("Basic", "List Bullet")
    document.add_paragraph("Pro", "List Bullet")
    table = document.add_table(2, 3)
    for cell, text in zip(table._cells, ["Plan", "", "Price", "Pro", "yes", "$20"], strict=True):
        cell.text = text
    document.add_paragraph("The end.")

    assert extract_file(save(document), "a.docx").blocks == [
        Block("Guide", is_heading=True),
        Block("Plans", is_heading=True),
        Block("Two plans."),
        Block("- Basic\n- Pro\nPlan | | Price\nPro | yes | $20"),
        Block("The end."),
    ]


def test_docx_style_based_on_a_heading_is_a_heading():
    document = Document()
    style = document.styles.add_style("Company Title", 1)
    style.base_style = document.styles["Heading 2"]
    document.add_paragraph("Refunds", style)

    assert extract_file(save(document), "a.docx").blocks == [Block("Refunds", is_heading=True)]


def test_docx_tracked_changes_and_form_fields():
    body = """
        <w:p><w:r><w:t>Price is </w:t></w:r><w:del><w:r><w:t>10</w:t></w:r></w:del>
        <w:ins><w:r><w:t>20</w:t></w:r></w:ins></w:p>
        <w:sdt><w:sdtContent><w:p><w:r><w:t>In a field</w:t></w:r></w:p></w:sdtContent></w:sdt>
    """
    assert texts(docx_with_body(body), "a.docx") == ["Price is 20", "In a field"]


def test_docx_with_other_alphabets_and_emoji():
    assert texts(make_docx(WORLD), "a.docx") == [WORLD]


def test_docx_entities_are_never_loaded(tmp_path):
    secret = tmp_path / "secret.txt"
    secret.write_text("do not leak")
    doctype = f'<!DOCTYPE d [<!ENTITY x SYSTEM "{secret.as_uri()}">]>'
    data = docx_with_body("<w:p><w:r><w:t>Before &x; after</w:t></w:r></w:p>", before=doctype)

    assert "leak" not in " ".join(texts(data, "a.docx"))


def test_docx_entity_bomb():
    entities = '<!ENTITY a "aaaaaaaaaa">' + "".join(
        f'<!ENTITY {name} "{f"&{previous};" * 10}">'
        for previous, name in zip("abcdefgh", "bcdefghi", strict=True)
    )
    body = "<w:p><w:r><w:t>Text &i;</w:t></w:r></w:p>"
    data = docx_with_body(body, before=f"<!DOCTYPE d [{entities}]>")

    with pytest.raises(CorruptedFileError):
        extract_file(data, "a.docx")


@pytest.mark.parametrize(
    "changes",
    [
        {DOCUMENT: b" " * 5_000_000},  # compression ratio
        {f"word/extra{number}.xml": b"" for number in range(limits.MAX_DOCX_ENTRIES)},
    ],
)
def test_docx_bombs(changes):
    with pytest.raises(FileTooLargeError, match="once unpacked"):
        extract_file(change_docx(DOCX, changes), "a.docx")


def test_docx_unpacked_size_limit(monkeypatch):
    monkeypatch.setattr("reach_copilot.knowledge.word.MAX_DOCX_UNPACKED_BYTES", 10_000)

    with pytest.raises(FileTooLargeError, match="once unpacked"):
        extract_file(DOCX, "a.docx")


def test_docx_that_lies_about_its_unpacked_size():
    data = change_docx(DOCX, {DOCUMENT: b" " * 5_000_000})
    data = data.replace(struct.pack("<L", 5_000_000), struct.pack("<L", 100))

    with pytest.raises(CorruptedFileError):
        extract_file(data, "a.docx")


def test_docx_pictures_are_never_unpacked():
    data = change_docx(DOCX, {"word/media/huge.png": b"\0" * 30_000_000})

    assert texts(data, "a.docx") == ["Hello from Word"]


def test_docx_with_password():
    encrypted_office = OLD_OFFICE + "EncryptedPackage".encode("utf-16-le")
    encrypted_zip = bytearray(DOCX)
    with ZipFile(BytesIO(DOCX)) as archive:
        entries = len(archive.infolist())
    position = 0
    for _ in range(entries):
        position = encrypted_zip.index(b"PK\x01\x02", position) + 8
        encrypted_zip[position] |= 1

    for data in (encrypted_office, bytes(encrypted_zip)):
        with pytest.raises(EncryptedFileError, match="password"):
            extract_file(data, "a.docx")


# HTML


def test_html_structure():
    page = """<!-- note --><!DOCTYPE html><html><head><title>Tab</title></head><body>
        <nav>Menu</nav><h1>Pricing <em>plans</em></h1>
        <p>Pay
           monthly.<br>Cancel any time.</p>
        <ul><li>Basic<ol><li>Mail</li><li><p>Chat</p></li></ol></li><li></li></ul>
        <div>After</div>
        <table><tr><th>Plan</th><th>Price</th></tr><tr><td><p>Pro</p></td><td>$20</td></tr></table>
        <pre>a
  b</pre><script>track()</script></body></html>"""

    assert extract_file(page.encode(), "a.html").blocks == [
        Block("Pricing plans", is_heading=True),
        Block("Pay monthly.\nCancel any time."),
        Block("- Basic\n  1. Mail\n  2. Chat"),
        Block("After"),
        Block("Plan | Price\nPro | $20"),
        Block("a\n  b"),
    ]


def test_html_encoding_named_by_the_page():
    page = '<html><meta charset="windows-1251"><p>Привет</p></html>'

    assert texts(page.encode("cp1251"), "a.html") == ["Привет"]


def test_html_with_too_many_tags():
    with pytest.raises(FileTooLargeError, match="HTML page"):
        extract_file(b"<html>" + b"<b>" * limits.MAX_HTML_TAGS, "a.html")


def test_deeply_nested_html():
    page = "<html>" + "<div>" * 20_000 + "Deep" + "</div>" * 20_000

    assert texts(page.encode(), "a.html") == ["Deep"]


def test_links_are_never_followed(monkeypatch):
    def refuse(*_args, **_options):
        raise AssertionError("A file caused an outside action")

    monkeypatch.setattr("socket.socket.connect", refuse)
    monkeypatch.setattr(urllib.request, "urlopen", refuse)
    monkeypatch.setattr(subprocess, "Popen", refuse)
    page = b'<html><link href="http://a.test/x.css"><img src="http://a.test/x.png">Text</html>'

    assert texts(page, "a.html") == ["Text"]


def test_deeply_nested_lists_stay_small():
    page = "<html>" + "<ul><li>x" * 20_000

    assert len(texts(page.encode(), "a.html")[0]) < 20_000 * 15


# Text


@pytest.mark.parametrize("encoding", ["utf-8", "utf-8-sig", "utf-16", "utf-32"])
def test_text_encodings(encoding):
    assert texts(WORLD.encode(encoding), "a.txt") == [WORLD]


def test_old_western_text():
    assert texts("Le café est à côté".encode("cp1252"), "a.txt") == ["Le café est à côté"]


def test_text_in_an_unknown_old_encoding_is_refused_instead_of_garbled():
    with pytest.raises(UnsupportedTypeError, match="UTF-8"):
        extract_file("Привет, как дела".encode("cp1251"), "a.txt")


def test_same_file_gives_the_same_result():
    assert extract_file(DOCX, "a.docx") == extract_file(DOCX, "a.docx")
