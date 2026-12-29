"""Limits on untrusted files.

Bounded here: file size, PDF pages, unpacked DOCX size, HTML size and tags, extracted text,
and how far pypdf may unpack or parse any one stream.

Not bounded here: total time and total memory. A PDF within every limit can still be slow,
for example when hundreds of pages reuse one heavy stream, and parsed XML or HTML takes many
times its size in memory. So isolation.py reads every source in a process of its own, which is
killed when it goes over its time or memory limit.
"""

MEGABYTE = 1024 * 1024

MAX_FILE_BYTES = 20 * MEGABYTE
MAX_TEXT_CHARACTERS = 2_000_000

MAX_PDF_PAGES = 500
MAX_PDF_STREAM_BYTES = 20 * MEGABYTE
MAX_PDF_STREAM_WORK_BYTES = 60 * MEGABYTE
MAX_PDF_STREAM_ITEMS = 1_000_000

MAX_DOCX_ENTRIES = 2_000
MAX_DOCX_UNPACKED_BYTES = 25 * MEGABYTE
MAX_DOCX_COMPRESSION_RATIO = 100

MAX_HTML_CHARACTERS = 2_000_000
MAX_HTML_TAGS = 100_000
