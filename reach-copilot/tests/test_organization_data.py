"""Exporting an organization's data, and deleting an organization."""

import csv
import io
import json
import time
import uuid
import zipfile
from datetime import UTC, datetime, timedelta

import pytest
from dramatiq import Message
from dramatiq.brokers.stub import StubBroker
from fastapi_users.password import PasswordHelper
from redis.exceptions import ConnectionError as RedisConnectionError
from sqlalchemy import func, select, update
from structlog.testing import capture_logs
from tenant_rows import add_rows

from reach_copilot.all_models import Base
from reach_copilot.audit.models import AuditLog
from reach_copilot.csv_cells import csv_cell
from reach_copilot.jobs.job import QUEUE, JobContext, organization_job, tracked_job
from reach_copilot.jobs.models import JobRun
from reach_copilot.jobs.scheduler import SCHEDULES
from reach_copilot.jobs.worker import JOBS
from reach_copilot.knowledge.models import KnowledgeChunk, KnowledgeSource
from reach_copilot.models import Organization, Poster, Role, User
from reach_copilot.organization_data import archive, delete_again, deletion
from reach_copilot.organization_data.contents import (
    EXPORTED,
    LEFT_OUT,
    exported_columns,
    tenant_models,
)
from reach_copilot.organization_data.export import delete_old_exports, export_organization
from reach_copilot.organization_data.models import DataExport, DataExportPiece
from reach_copilot.tenancy import all_organizations_session, organization_session

PASSWORD = "correct horse battery"
NOT_OWNERS = sorted(set(Role) - {Role.OWNER})


def path(organization, rest=""):
    return f"/api/v1/organizations/{organization.id}{rest}"


@pytest.fixture
def rows(owner_engine, organizations):
    """A row in every table for each of the two organizations."""
    with owner_engine.begin() as connection:
        return [add_rows(connection, organization) for organization in organizations]


@pytest.fixture
def no_rows_of_exports(session, rows):
    """The made-up export would count as the newest one."""
    session.query(DataExport).delete()
    session.commit()


@pytest.fixture
def work(app, database, redis_client):
    """Runs the jobs waiting in the queue, as a worker would."""

    def work():
        jobs = {job.name: job for job in JOBS}
        for message_id, raw in redis_client.hgetall(f"dramatiq:{QUEUE}.msgs").items():
            redis_client.hdel(f"dramatiq:{QUEUE}.msgs", message_id)
            redis_client.lrem(f"dramatiq:{QUEUE}", 0, message_id)
            message = Message.decode(raw)
            jobs[message.actor_name].run(JobContext(database, app.state.broker), *message.args)

    return work


@pytest.fixture
def owner_of(client_for, session):
    """An owner who knows their password."""

    def owner_of(organization, role=Role.OWNER):
        client = client_for(organization, role)
        password_hash = PasswordHelper().hash(PASSWORD)
        session.execute(
            update(User).where(User.id == client.user_id).values(hashed_password=password_hash)
        )
        session.commit()
        return client

    return owner_of


def make_export(client, organization, work):
    started = client.post(path(organization, "/data-export"))
    assert started.status_code == 202, started.text
    work()
    return client.get(path(organization, "/data-export")).json()


def download(client, organization, export):
    return client.get(path(organization, f"/data-export/{export['id']}/file"))


def open_zip(response):
    assert response.status_code == 200, response.text
    return zipfile.ZipFile(io.BytesIO(response.content))


def read_csv(file, name):
    return list(csv.DictReader(io.StringIO(file.read(name).decode("utf-8-sig"))))


# What an export holds


def test_every_table_is_exported_or_left_out_with_a_reason():
    """If this fails for a new table, add it to EXPORTED or LEFT_OUT in contents.py."""
    assert not EXPORTED.keys() & LEFT_OUT.keys()
    assert EXPORTED.keys() | LEFT_OUT.keys() == tenant_models().keys()
    assert all(LEFT_OUT.values())


@pytest.mark.parametrize("table", sorted(EXPORTED))
def test_left_out_columns_exist_and_something_remains(table):
    model = tenant_models()[table]

    assert EXPORTED[table].without <= set(model.__table__.columns.keys())
    assert exported_columns(model)


@pytest.mark.usefixtures("no_rows_of_exports")
def test_an_export_holds_the_rows_of_this_organization_only(
    client_for, organizations, rows, work, session
):
    first, second = organizations
    own, other = rows
    client = client_for(first, Role.OWNER)

    state = make_export(client, first, work)
    response = download(client, first, state["export"])
    file = open_zip(response)

    assert file.testzip() is None
    assert state["run"]["status"] == "succeeded"
    assert state["run"]["result_id"] == state["export"]["id"]
    assert int(response.headers["content-length"]) == state["export"]["size_bytes"]
    assert response.headers["cache-control"] == "no-store, no-transform"
    assert response.headers["content-disposition"].startswith("attachment;")

    names = file.namelist()
    for table in EXPORTED:
        [name] = [name for name in names if name.rpartition(".")[0] == table]
        content = json.loads(file.read(name)) if name.endswith(".json") else read_csv(file, name)
        assert str(own[table]) in [row["id"] for row in content], table
        assert "organization_id" not in content[0]
    assert not [name for name in names if name.partition(".")[0] in LEFT_OUT]

    everything = b"\n".join(file.read(name) for name in names).decode()
    assert "Second" not in everything
    assert not [table for table, row_id in other.items() if str(row_id) in everything]
    readme = file.read("README.txt").decode()
    assert all(table in readme for table in EXPORTED | LEFT_OUT)
    started, downloaded = session.scalars(
        select(AuditLog.action)
        .where(AuditLog.actor_user_id == client.user_id)
        .order_by(AuditLog.number)
    )
    assert (started, downloaded) == ("data_export_started", "data_export_downloaded")


@pytest.mark.usefixtures("no_rows_of_exports")
def test_secrets_and_internal_values_stay_out(client_for, organizations, rows, work, session):
    first, _ = organizations
    client = client_for(first, Role.OWNER)
    token_hash = session.scalar(
        text_of("invitations", "token_hash").where(ids("invitations") == rows[0]["invitations"])
    )

    file = open_zip(download(client, first, make_export(client, first, work)["export"]))
    everything = b"\n".join(file.read(name) for name in file.namelist()).decode()

    assert token_hash
    assert token_hash not in everything
    assert "password-hash" not in everything
    assert "token_hash" not in everything
    assert "0.125" not in everything


def text_of(table, column):
    return select(Base.metadata.tables[table].c[column])


def ids(table):
    return Base.metadata.tables[table].c.id


@pytest.mark.usefixtures("no_rows_of_exports")
def test_members_uploads_and_formulas(client_for, organizations, rows, work, session):
    first, _ = organizations
    client = client_for(first, Role.OWNER)
    emails = set(session.scalars(select(User.email)))

    file = open_zip(download(client, first, make_export(client, first, work)["export"]))

    members = read_csv(file, "organization_members.csv")
    assert {member["email"] for member in members} < emails
    assert len(members) == 2
    [upload] = [name for name in file.namelist() if name.startswith("uploaded_files/")]
    assert upload == f"uploaded_files/{rows[0]['knowledge_sources']} b.txt"
    assert file.read(upload) == b"Our product sends invoices"
    [keyword] = read_csv(file, "keywords.csv")
    assert keyword["text"].startswith("'=")
    # Nothing runs JSON, so its values stay as they are.
    [product] = json.loads(file.read("products.json"))
    assert product["facts"] == {"nested": "=json-facts"}


@pytest.mark.parametrize(
    ("value", "cell"),
    [
        ("=1+1", "'=1+1"),
        ("+1", "'+1"),
        ("-1", "'-1"),
        ("@SUM(A1)", "'@SUM(A1)"),
        ("\t=1", "'\t=1"),
        ("\r=1", "'\r=1"),
        ("  =1", "'  =1"),
        ("＝1", "'＝1"),  # noqa: RUF001
        (["=1", "b"], "'=1; b"),
        ("a=1", "a=1"),
        ("", ""),
        (None, ""),
        (-1, "-1"),
        (True, "yes"),
        (datetime(2026, 12, 28, tzinfo=UTC), "2026-12-28T00:00:00+00:00"),
    ],
)
def test_cells_cannot_run_as_formulas(value, cell):
    assert csv_cell(value) == cell


def test_a_large_export_is_saved_in_pieces(client_for, organizations, session, work, monkeypatch):
    first, _ = organizations
    monkeypatch.setattr(archive, "PIECE_BYTES", 1000)
    monkeypatch.setattr(archive, "ROWS_AT_ONCE", 7)
    session.add_all(
        Poster(organization_id=first.id, name=uuid.uuid4().hex, reddit_username=f"user_{number}")
        for number in range(200)
    )
    session.commit()
    client = client_for(first, Role.OWNER)

    state = make_export(client, first, work)
    sizes = session.scalars(
        select(func.length(DataExportPiece.data)).order_by(DataExportPiece.position)
    ).all()

    assert len(sizes) > 5
    assert set(sizes[:-1]) == {1000}
    file = open_zip(download(client, first, state["export"]))
    assert file.testzip() is None
    assert len(read_csv(file, "posters.csv")) == 200


# Who may export, and for how long


@pytest.mark.parametrize("role", NOT_OWNERS)
def test_only_owners_export_and_delete(client_for, organizations, session, role):
    first, _ = organizations
    client = client_for(first, role)
    body = {"name": "First", "password": PASSWORD}

    answers = [
        client.get(path(first, "/data-export")),
        client.post(path(first, "/data-export")),
        client.get(path(first, f"/data-export/{uuid.uuid4()}/file")),
        client.post(path(first, "/deletion"), json=body),
    ]

    assert [answer.status_code for answer in answers] == [403] * 4
    assert session.scalar(select(func.count(Organization.id))) == 2


def test_another_organizations_export_is_out_of_reach(client_for, organizations, work):
    first, second = organizations
    export = make_export(client_for(first, Role.OWNER), first, work)["export"]
    stranger = client_for(second, Role.OWNER)

    assert download(stranger, first, export).status_code == 404
    assert download(stranger, second, export).status_code == 404
    assert stranger.get(path(first, "/data-export")).status_code == 404
    assert stranger.post(path(first, "/data-export")).status_code == 404
    assert stranger.get(path(second, "/data-export")).json() == {"export": None, "run": None}


def test_a_download_needs_the_sign_in_and_role_each_time(client_for, organizations, work, session):
    first, _ = organizations
    client = client_for(first, Role.OWNER)
    export = make_export(client, first, work)["export"]
    assert download(client, first, export).status_code == 200

    session.execute(update(Base.metadata.tables["organization_members"]).values(roles=[Role.ADMIN]))
    session.commit()
    assert download(client, first, export).status_code == 403
    client.cookies.clear()
    assert download(client, first, export).status_code == 401


def test_an_expired_export_is_refused_and_then_deleted(
    client_for, organizations, work, session, database, app
):
    first, second = organizations
    client = client_for(first, Role.OWNER)
    expired = make_export(client, first, work)["export"]
    session.execute(update(DataExport).values(expires_at=datetime.now(UTC) - timedelta(minutes=1)))
    session.commit()
    other = client_for(second, Role.OWNER)
    kept = make_export(other, second, work)["export"]

    assert client.get(path(first, "/data-export")).json()["export"] is None
    assert download(client, first, expired).status_code == 404

    delete_old_exports.run(JobContext(database, app.state.broker), "2026-12-28T09:05")

    assert [str(export_id) for export_id in session.scalars(select(DataExport.id))] == [kept["id"]]
    assert {str(i) for i in session.scalars(select(DataExportPiece.export_id))} == {kept["id"]}
    assert delete_old_exports in [schedule.job for schedule in SCHEDULES]


def test_one_export_is_made_at_a_time_and_replaces_the_last(
    client_for, organizations, work, session
):
    first, _ = organizations
    client = client_for(first, Role.OWNER)
    earlier = make_export(client, first, work)["export"]

    run_ids = {client.post(path(first, "/data-export")).json()["id"] for _ in range(2)}
    assert len(run_ids) == 1
    # The earlier file can be used until the new one is done.
    assert client.get(path(first, "/data-export")).json()["export"] == earlier
    work()

    later = client.get(path(first, "/data-export")).json()["export"]
    assert later["id"] != earlier["id"]
    assert [str(export_id) for export_id in session.scalars(select(DataExport.id))] == [later["id"]]


def test_an_export_that_broke_off_is_never_offered(
    client_for, organizations, work, session, monkeypatch
):
    first, _ = organizations
    client = client_for(first, Role.OWNER)
    monkeypatch.setattr(archive, "PIECE_BYTES", 10)

    def broken(*_):
        raise ValueError("no")

    with monkeypatch.context() as during, pytest.raises(ValueError, match="no"):
        during.setattr(archive, "write_uploads", broken)
        make_export(client, first, work)
    assert session.scalar(select(func.count(DataExportPiece.id))) > 0
    assert client.get(path(first, "/data-export")).json()["export"] is None

    # The next attempt cleans up.
    run_id = session.scalar(select(JobRun.id))
    context = JobContext(client.app.state.engine, client.app.state.broker)
    export_organization.run(context, str(first.id), str(run_id))

    export = client.get(path(first, "/data-export")).json()["export"]
    assert open_zip(download(client, first, export)).testzip() is None
    assert session.scalar(select(func.count(DataExport.id))) == 1


def test_exports_are_limited(client_for, organizations, work):
    client = client_for(organizations[0], Role.OWNER)
    for _ in range(5):
        make_export(client, organizations[0], work)

    assert client.post(path(organizations[0], "/data-export")).status_code == 429


# Deleting an organization


def contents(engine):
    """Every row of every table. Large values are cut short by repr."""
    with engine.connect() as connection:
        return {
            table.name: sorted(repr(tuple(row)) for row in connection.execute(select(table)))
            for table in Base.metadata.sorted_tables
        }


def test_deleting_one_organization_leaves_every_row_of_the_other(
    owner_of, organizations, rows, owner_engine, work
):
    first, second = organizations
    client = owner_of(first)
    before = contents(owner_engine)
    for table in tenant_models():
        for organization in organizations:
            assert any(str(organization.id) in row for row in before[table]), table
    kept = {
        table: [row for row in found if str(second.id) in row]
        for table, found in before.items()
        if table in tenant_models()
    }

    deleted = client.post(path(first, "/deletion"), json={"name": " First ", "password": PASSWORD})
    assert deleted.status_code == 204, deleted.text
    work()

    after = contents(owner_engine)
    assert {table: after[table] for table in kept} == kept
    assert not [table for table, found in after.items() if str(first.id) in repr(found)]
    # Accounts belong to people, who may be in other organizations too.
    assert after["users"] == before["users"]
    assert after["session_tokens"] == before["session_tokens"]
    assert client.get("/api/v1/auth/me").json()["organizations"] == []
    assert client.get(path(first)).status_code == 404


@pytest.mark.parametrize(
    ("body", "status", "code"),
    [
        ({"name": "first", "password": PASSWORD}, 409, "wrong_name"),
        ({"name": "Second", "password": PASSWORD}, 409, "wrong_name"),
        ({"name": "First", "password": "a wrong password"}, 403, "wrong_password"),
        ({"name": "First"}, 422, "validation_error"),
    ],
)
def test_deleting_needs_the_name_and_the_password(
    owner_of, organizations, session, body, status, code
):
    client = owner_of(organizations[0])

    refused = client.post(path(organizations[0], "/deletion"), json=body)

    assert (refused.status_code, refused.json()["error"]["code"]) == (status, code)
    assert session.scalar(select(func.count(Organization.id))) == 2


def test_guessing_the_password_is_limited(owner_of, organizations):
    client = owner_of(organizations[0])
    body = {"name": "First", "password": "a wrong password"}
    statuses = [
        client.post(path(organizations[0], "/deletion"), json=body).status_code for _ in range(11)
    ]

    assert statuses == [403] * 10 + [429]


def test_an_owner_cannot_delete_another_organization(owner_of, organizations, session):
    client = owner_of(organizations[0])
    body = {"name": "Second", "password": PASSWORD}

    assert client.post(path(organizations[1], "/deletion"), json=body).status_code == 404
    assert session.scalar(select(func.count(Organization.id))) == 2


def test_all_members_are_told(app, owner_of, organizations, session):
    first, second = organizations
    client = owner_of(first)
    colleague, stranger = owner_of(first, Role.ANALYST), owner_of(second)
    emails = dict(session.execute(select(User.id, User.email)).all())

    client.post(path(first, "/deletion"), json={"name": "First", "password": PASSWORD})

    sent = app.state.email_sender.sent
    assert {message.to for message in sent} == {
        emails[client.user_id],
        emails[colleague.user_id],
    }
    assert emails[stranger.user_id] not in {message.to for message in sent}
    assert all("First" in message.body for message in sent)
    assert all(emails[client.user_id] in message.body for message in sent)


def test_redis_forgets_the_organization(app, owner_of, organizations, redis_client, work):
    first, second = organizations
    client = owner_of(first)
    broker = app.state.broker
    for organization in organizations:
        redis_client.set(f"reach:search:budget:{organization.id}:2026-12", 3)
        redis_client.set(f"reach:once:scan:{organization.id}:week", "done")
        message = export_organization.message((str(organization.id), str(uuid.uuid4())), {})
        broker.enqueue(message)
        broker.enqueue(message.copy(), delay=60_000)
        failed = f"dramatiq:{QUEUE}.XQ"
        # Failed just now: Dramatiq clears out old ones at random moments.
        now = time.time() * 1000
        redis_client.zadd(failed, {f"failed-{organization.id}": now})
        redis_client.hset(f"{failed}.msgs", f"failed-{organization.id}", message.encode())

    client.post(path(first, "/deletion"), json={"name": "First", "password": PASSWORD})
    forget = [
        Message.decode(raw)
        for raw in redis_client.hvals(f"dramatiq:{QUEUE}.msgs")
        if b"forget_organization" in raw
    ]
    assert [message.args for message in forget] == [(str(first.id),)]
    deletion.forget_organization.run(JobContext(app.state.engine, broker), str(first.id))

    left = b"".join(everything_in(redis_client))
    assert str(first.id).encode() not in left
    assert str(second.id).encode() in left
    assert redis_client.llen(f"dramatiq:{QUEUE}") == 1
    assert redis_client.llen(f"dramatiq:{QUEUE}.DQ") == 1
    assert redis_client.zcard(f"dramatiq:{QUEUE}.XQ") == 1


def everything_in(redis_client):
    for key in redis_client.scan_iter():
        yield key
        kind = redis_client.type(key)
        if kind == b"hash":
            yield from redis_client.hgetall(key).values()
        elif kind == b"list":
            yield from redis_client.lrange(key, 0, -1)
        elif kind == b"zset":
            yield from redis_client.zrange(key, 0, -1)


def test_each_deletion_leaves_an_impersonal_record(owner_of, organizations):
    first_id = str(organizations[0].id)
    client = owner_of(organizations[0])

    with capture_logs() as logs:
        client.post(
            path(organizations[0], "/deletion"), json={"name": "First", "password": PASSWORD}
        )

    [record] = [entry for entry in logs if entry["event"] == "organization_deleted"]
    assert record == {
        "event": "organization_deleted",
        "log_level": "info",
        "organization_id": first_id,
    }


@pytest.mark.usefixtures("redis_client")
def test_a_command_repeats_deletions_after_a_restore(
    organizations, rows, owner_engine, test_settings, monkeypatch, capsys
):
    first, second = organizations
    before = contents(owner_engine)
    monkeypatch.setattr(delete_again, "Settings", lambda: test_settings)
    missing = str(uuid.uuid4())

    with pytest.raises(SystemExit):
        delete_again.main([str(first.id), "not-an-id"])
    assert contents(owner_engine) == before

    delete_again.main([str(first.id), missing])
    printed = capsys.readouterr().out
    assert f"{first.id}: deleted" in printed
    assert f"{missing}: not found" in printed
    assert "organization_deleted" in printed

    after = contents(owner_engine)
    assert not [table for table, found in after.items() if str(first.id) in repr(found)]
    for table in tenant_models():
        assert after[table] == [row for row in before[table] if str(second.id) in row], table


def test_redis_keeps_what_belongs_to_a_living_organization(app, organizations, redis_client):
    key = f"reach:search:budget:{organizations[0].id}:2026-12"
    redis_client.set(key, 3)

    context = JobContext(app.state.engine, app.state.broker)
    deletion.forget_organization.run(context, str(organizations[0].id))

    assert redis_client.exists(key)


def test_deleting_works_while_the_queue_is_down(app, owner_of, organizations, session, monkeypatch):
    client = owner_of(organizations[0])

    def down(*_args, **_options):
        raise RedisConnectionError

    monkeypatch.setattr(app.state.broker, "enqueue", down)
    body = {"name": "First", "password": PASSWORD}

    assert client.post(path(organizations[0], "/deletion"), json=body).status_code == 204
    assert session.scalars(select(Organization.name)).all() == ["Second"]


def test_deleting_does_not_wait_for_ever_for_other_work(
    owner_of, organizations, session_for, session, monkeypatch
):
    monkeypatch.setattr(deletion, "LOCK_TIMEOUT", "100ms")
    first, _ = organizations
    client = owner_of(first)
    body = {"name": "First", "password": PASSWORD}
    busy = session_for(first)
    busy.add(Poster(name="Ann", reddit_username="ann"))
    busy.flush()

    refused = client.post(path(first, "/deletion"), json=body)
    assert (refused.status_code, refused.json()["error"]["code"]) == (409, "organization_busy")
    assert session.scalar(select(func.count(Organization.id))) == 2

    busy.commit()
    assert client.post(path(first, "/deletion"), json=body).status_code == 204


def delete_now(engine, organization_id):
    with all_organizations_session(engine) as session:
        session.delete(session.get_one(Organization, organization_id))
        session.commit()


def test_running_jobs_end_quietly_with_their_organization(database, organizations):
    first, _ = organizations
    first_id = first.id
    broker = StubBroker()
    context = JobContext(database, broker)

    @organization_job()
    def plain(session):
        delete_now(database, first_id)
        session.add(Poster(name="Ann", reddit_username="ann"))

    plain.run(context, str(first_id))

    with all_organizations_session(database) as session:
        session.add(Organization(id=first_id, name="First"))
        session.commit()

    @tracked_job()
    def tracked(session, run):
        delete_now(database, first_id)
        session.add(Poster(name="Ann", reddit_username="ann"))
        session.flush()

    broker.declare_queue(QUEUE)
    with organization_session(database, first_id) as session:
        run_id = tracked.start(broker, session, None).id
    tracked.run(context, str(first_id), str(run_id))
    # A message that waited until after the deletion does nothing.
    tracked.run(context, str(first_id), str(run_id))

    with all_organizations_session(database) as session:
        assert session.scalar(select(func.count(Poster.id))) == 0
        assert session.scalar(select(func.count(JobRun.id))) == 0


def test_an_export_ends_when_its_organization_is_deleted(
    client_for, organizations, session, database, monkeypatch, work
):
    first, _ = organizations
    client = client_for(first, Role.OWNER)
    first_id = first.id
    monkeypatch.setattr(archive, "PIECE_BYTES", 10)
    original = archive.write_uploads

    def deleted_meanwhile(*args):
        delete_now(database, first_id)
        original(*args)

    monkeypatch.setattr(archive, "write_uploads", deleted_meanwhile)
    client.post(path(first, "/data-export"))
    work()

    assert session.scalar(select(func.count(DataExport.id))) == 0
    assert session.scalar(select(func.count(DataExportPiece.id))) == 0


def test_other_errors_still_fail_the_job(database, organizations):
    @organization_job()
    def broken(session):
        raise ValueError("no")

    with pytest.raises(ValueError, match="no"):
        broken.run(JobContext(database, StubBroker()), str(organizations[0].id))


def test_the_filler_covers_what_is_never_exported(rows, session):
    """Otherwise the checks above for vectors and file contents would prove nothing."""
    assert session.scalar(select(func.count(KnowledgeChunk.id))) == 2
    assert session.scalar(select(func.count(KnowledgeSource.id))) == 2
