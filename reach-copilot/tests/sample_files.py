"""Builds small sample files in code, so no binary files are committed."""

import zlib
from io import BytesIO
from zipfile import ZIP_DEFLATED, ZipFile

from docx import Document
from pypdf import PdfWriter
from pypdf.generic import (
    ArrayObject,
    DecodedStreamObject,
    DictionaryObject,
    NameObject,
    NumberObject,
    StreamObject,
)

OLD_OFFICE = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1" + b"\0" * 512
PNG = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR" + bytes(range(256)) * 4
DOCUMENT = "word/document.xml"


def make_pdf(*pages, password=None, owner_password=None):
    """Each page is a list of lines. Any characters work: the font maps codes to them."""
    letters = sorted({letter for lines in pages for line in lines for letter in line})
    codes = {letter: code for code, letter in enumerate(letters, start=1)}
    writer = PdfWriter()
    font = writer._add_object(make_font(writer, codes))
    for lines in pages:
        page = writer.add_blank_page(width=600, height=800)
        page[NameObject("/Resources")] = DictionaryObject(
            {NameObject("/Font"): DictionaryObject({NameObject("/F1"): font})}
        )
        shown = [f"<{''.join(f'{codes[letter]:02x}' for letter in line)}> Tj T*" for line in lines]
        content = f"BT /F1 12 Tf 14 TL 50 750 Td {' '.join(shown)} ET"
        set_content(writer, page, content.encode())
    if password is not None or owner_password is not None:
        writer.encrypt(password or "", owner_password, algorithm="AES-256")
    return save(writer)


def make_font(writer, codes):
    rows = [f"<{code:02x}> <{char.encode('utf-16-be').hex()}>" for char, code in codes.items()]
    cmap = DecodedStreamObject()
    cmap.set_data(
        "\n".join(
            [
                "begincmap 1 begincodespacerange <00> <ff> endcodespacerange",
                f"{len(rows)} beginbfchar",
                *rows,
                "endbfchar endcmap",
            ]
        ).encode()
    )
    return DictionaryObject(
        {
            NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/Type1"),
            NameObject("/BaseFont"): NameObject("/Helvetica"),
            NameObject("/ToUnicode"): writer._add_object(cmap),
        }
    )


def make_drawn_pdf(*drawn):
    """One page with (x, y, text) pieces, drawn in the given order.

    Every letter is 6 points wide, and the text is 10 points high.
    """
    letters = sorted({letter for _, _, text in drawn for letter in text})
    codes = {letter: code for code, letter in enumerate(letters, start=1)}
    writer = PdfWriter()
    font = make_font(writer, codes)
    font[NameObject("/FirstChar")] = NumberObject(1)
    font[NameObject("/LastChar")] = NumberObject(len(letters))
    font[NameObject("/Widths")] = ArrayObject([NumberObject(600)] * len(letters))
    page = writer.add_blank_page(width=600, height=800)
    page[NameObject("/Resources")] = DictionaryObject(
        {NameObject("/Font"): DictionaryObject({NameObject("/F1"): writer._add_object(font)})}
    )
    shown = [
        f"1 0 0 1 {x} {y} Tm <{''.join(f'{codes[letter]:02x}' for letter in text)}> Tj"
        for x, y, text in drawn
    ]
    set_content(writer, page, f"BT /F1 10 Tf {' '.join(shown)} ET".encode())
    return save(writer)


def set_content(writer, page, content):
    stream = DecodedStreamObject()
    stream.set_data(content)
    page[NameObject("/Contents")] = writer._add_object(stream)


def make_pdf_bomb(unpacked_bytes):
    """A page whose tiny compressed content unpacks to a huge size."""
    writer = PdfWriter()
    page = writer.add_blank_page(width=600, height=800)
    font = DictionaryObject(
        {
            NameObject("/Type"): NameObject("/Font"),
            NameObject("/Subtype"): NameObject("/Type1"),
            NameObject("/BaseFont"): NameObject("/Helvetica"),
        }
    )
    page[NameObject("/Resources")] = DictionaryObject(
        {NameObject("/Font"): DictionaryObject({NameObject("/F1"): font})}
    )
    stream = StreamObject()
    stream._data = zlib.compress(b" " * unpacked_bytes, 9)
    stream[NameObject("/Filter")] = NameObject("/FlateDecode")
    stream[NameObject("/Length")] = NumberObject(len(stream._data))
    page[NameObject("/Contents")] = writer._add_object(stream)
    return save(writer)


def save(document):
    file = BytesIO()
    document.write(file) if isinstance(document, PdfWriter) else document.save(file)
    return file.getvalue()


def make_docx(*paragraphs):
    """Each paragraph is text, or a (style, text) pair."""
    document = Document()
    for paragraph in paragraphs:
        style, text = paragraph if isinstance(paragraph, tuple) else (None, paragraph)
        document.add_paragraph(text, style)
    return save(document)


def make_zip(parts, compression=ZIP_DEFLATED):
    file = BytesIO()
    with ZipFile(file, "w", compression) as archive:
        for name, content in parts.items():
            archive.writestr(name, content)
    return file.getvalue()


def change_docx(data, changes, compression=ZIP_DEFLATED):
    """The same document with some parts replaced or added."""
    with ZipFile(BytesIO(data)) as archive:
        parts = {name: archive.read(name) for name in archive.namelist()}
    return make_zip(parts | changes, compression)


def docx_with_body(body, before=""):
    """A document whose body is the given raw XML."""
    space = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
    xml = f'{before}<w:document xmlns:w="{space}"><w:body>{body}</w:body></w:document>'
    return change_docx(make_docx(), {DOCUMENT: xml})
