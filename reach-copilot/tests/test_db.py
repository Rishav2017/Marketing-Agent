from alembic import command
from fastapi.testclient import TestClient
from sqlalchemy import text

from reach_copilot.db import build_engine
from reach_copilot.main import create_app
from reach_copilot.settings import Settings

HAS_VECTOR = text("SELECT count(*) FROM pg_extension WHERE extname = 'vector'")


def test_pgvector_finds_the_closest_match(session):
    closest = session.scalar(
        text(
            "SELECT name FROM (VALUES ('near', '[1,0]'::vector), ('far', '[0,1]'::vector))"
            " AS items(name, embedding) ORDER BY embedding <=> '[0.9,0.1]'::vector LIMIT 1"
        )
    )

    assert closest == "near"


def test_migrations_can_be_undone_and_reapplied(connection, migrations):
    command.downgrade(migrations, "base")
    assert connection.scalar(HAS_VECTOR) == 0

    command.upgrade(migrations, "head")
    assert connection.scalar(HAS_VECTOR) == 1


def test_migrations_match_the_models(migrations):
    command.check(migrations)


def test_ready_when_the_database_answers(engine, test_settings):
    with TestClient(create_app(test_settings)) as client:
        assert client.get("/ready").json() == {"status": "ready"}


def test_not_ready_when_the_database_is_down():
    settings = Settings(database_url="postgresql://reach:hidden-pw@127.0.0.1:1/reach")

    with TestClient(create_app(settings)) as client:
        response = client.get("/ready")
        assert client.get("/health").status_code == 200

    assert response.status_code == 503
    assert response.json() == {
        "error": {
            "code": "database_unavailable",
            "message": "Database unavailable",
            "request_id": response.headers["X-Request-ID"],
        }
    }


def test_not_ready_when_redis_is_down(engine, test_settings):
    settings = test_settings.model_copy(update={"redis_url": "redis://:hidden-pw@127.0.0.1:1/0"})

    with TestClient(create_app(settings)) as client:
        response = client.get("/ready")

    assert response.status_code == 503
    assert response.json()["error"]["code"] == "redis_unavailable"
    assert "hidden-pw" not in response.text


def test_plain_postgres_urls_use_the_installed_driver():
    engine = build_engine(Settings(database_url="postgresql://u:p@db.internal/reach"))

    assert engine.url.drivername == "postgresql+psycopg"
    assert engine.url.host == "db.internal"
