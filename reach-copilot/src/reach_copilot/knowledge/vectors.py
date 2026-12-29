"""The pgvector column type.

`halfvec` keeps 16 bits for each number instead of 32. That does not change the order of
results in practice, and halves what a search has to read.
"""

from collections.abc import Callable, Sequence
from typing import Any

from sqlalchemy import Dialect, Float
from sqlalchemy.dialects.postgresql.base import ischema_names
from sqlalchemy.sql.elements import ColumnElement
from sqlalchemy.types import UserDefinedType


class HalfVector(UserDefinedType[Sequence[float]]):
    cache_ok = True

    def __init__(self, dimension: int) -> None:
        self.dimension = dimension

    def get_col_spec(self, **_: Any) -> str:
        return f"HALFVEC({self.dimension})"

    def bind_processor(self, dialect: Dialect) -> Callable[[Sequence[float] | None], str | None]:
        return lambda vector: (
            None if vector is None else "[" + ",".join(str(float(value)) for value in vector) + "]"
        )

    def result_processor(
        self, dialect: Dialect, coltype: object
    ) -> Callable[[str | None], list[float] | None]:
        return lambda text: (
            None if text is None else [float(value) for value in text.strip("[]").split(",")]
        )


# Lets Alembic compare the column with the model.
ischema_names["halfvec"] = HalfVector


def cosine_distance(column: Any, vector: Sequence[float]) -> ColumnElement[float]:
    """0 for the same direction, 1 for unrelated, 2 for opposite."""
    distance: ColumnElement[float] = column.op("<=>", return_type=Float())(vector)
    return distance
