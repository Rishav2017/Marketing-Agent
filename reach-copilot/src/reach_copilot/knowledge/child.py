"""Reads one source in a process of its own. Started only by isolation.py.

Standard input holds one line of JSON and then the content. Standard output gets the chunks
or the reason they could not be read. This process has no secrets and no database.
"""

import json
import os
import resource
import sys
import time
from dataclasses import astuple
from threading import Thread
from typing import Any

from reach_copilot.knowledge.blocks import text_blocks
from reach_copilot.knowledge.chunks import chunk_blocks
from reach_copilot.knowledge.errors import FileError, NoReadableTextError
from reach_copilot.knowledge.extract import extract_file
from reach_copilot.website import Limits, Network, read_website

OUT_OF_MEMORY = 90  # the exit code
MEGABYTE = 1024 * 1024


def main(network: Network | None = None) -> None:
    # Anything a library prints must not mix with the answer.
    answer = os.fdopen(os.dup(1), "w", encoding="utf-8")
    os.dup2(2, 1)
    request = json.loads(sys.stdin.buffer.readline())
    limit_process(request["seconds"], request["megabytes"])
    try:
        result = read(request, sys.stdin.buffer.read(), network)
        with answer:
            json.dump(result, answer)
    except MemoryError:
        os._exit(OUT_OF_MEMORY)


def limit_process(seconds: int, megabytes: int) -> None:
    limit = megabytes * MEGABYTE
    if sys.platform == "linux":
        resource.setrlimit(resource.RLIMIT_DATA, (limit, limit))
    else:
        # macOS does not enforce memory limits, so developers' machines watch it instead.
        Thread(target=exit_above, args=(limit,), daemon=True).start()
    # The parent stops this process on time. These also hold if the parent has died.
    resource.setrlimit(resource.RLIMIT_CPU, (seconds + 1, seconds + 1))
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_FSIZE, (0, 0))  # no files


def exit_above(limit: int) -> None:
    while resource.getrusage(resource.RUSAGE_SELF).ru_maxrss <= limit:
        time.sleep(0.02)
    os._exit(OUT_OF_MEMORY)


def read(request: dict[str, Any], data: bytes, network: Network | None) -> dict[str, Any]:
    title = ""
    try:
        if request["kind"] == "web_page":
            website = read_website(request["name"], limits=Limits(max_pages=1), network=network)
            if not website.pages:
                problem = website.problems[0]
                return {"error": [problem.reason, problem.message]}
            title = website.pages[0].title
            blocks = text_blocks(website.pages[0].text)
        elif request["kind"] == "file":
            blocks = extract_file(data, request["name"]).blocks
        else:
            blocks = text_blocks(data.decode())
        chunks = chunk_blocks(blocks)
        if not chunks:
            raise NoReadableTextError("There is no readable text here.")
    except FileError as error:
        return {"error": [error.code, str(error)]}
    return {"title": title, "chunks": [astuple(chunk) for chunk in chunks]}


if __name__ == "__main__":
    main()
