import pytest
from sqlalchemy import delete, func, insert, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session, aliased

from reach_copilot.all_models import Base
from reach_copilot.models import (
    Organization,
    OrganizationMember,
    Person,
    Poster,
    Role,
    SessionToken,
    User,
)
from reach_copilot.tenancy import OrganizationOwned, OrganizationScopeError


@pytest.fixture
def posters(session, organizations):
    first, second = organizations
    pair = (
        Poster(organization_id=first.id, name="Ann", reddit_username="ann"),
        Poster(organization_id=second.id, name="Bob", reddit_username="bob"),
    )
    session.add_all(pair)
    session.commit()
    return pair


# People and their logins exist outside any one organization.
SHARED_TABLES = {Organization, User, Person, SessionToken}


def test_every_tenant_table_belongs_to_an_organization():
    for mapper in Base.registry.mappers:
        if mapper.class_ in SHARED_TABLES:
            continue
        assert issubclass(mapper.class_, OrganizationOwned), mapper.class_
        assert not mapper.local_table.c.organization_id.nullable, mapper.class_


def test_queries_return_only_own_rows(session_for, organizations, posters):
    first = session_for(organizations[0])
    other = aliased(Poster)

    assert first.scalars(select(Poster.name)).all() == ["Ann"]
    assert first.scalars(select(other.name)).all() == ["Ann"]
    assert first.scalar(select(func.count()).select_from(Poster)) == 1
    assert first.scalars(select(Organization.name)).all() == ["First"]
    in_subquery = select(Organization.name).where(
        select(Poster.id).where(Poster.name == "Bob").exists()
    )
    assert first.scalars(in_subquery).all() == []


def test_known_id_does_not_open_another_organizations_row(session_for, organizations, posters):
    first = session_for(organizations[0])

    assert first.get(Poster, posters[0].id).name == "Ann"
    assert first.get(Poster, posters[1].id) is None
    assert first.get(Organization, organizations[1].id) is None


def test_bulk_changes_leave_other_organizations_alone(session, session_for, organizations, posters):
    first = session_for(organizations[0])
    first.execute(update(Poster).values(name="Changed"))
    first.commit()
    session.expire_all()
    assert set(session.scalars(select(Poster.name))) == {"Changed", "Bob"}

    first.execute(delete(Poster))
    first.commit()
    session.expire_all()
    assert set(session.scalars(select(Poster.name))) == {"Bob"}


def test_new_rows_join_the_sessions_organization(session_for, organizations):
    first = session_for(organizations[0])
    poster = Poster(name="Cy", reddit_username="cy_1")
    first.add(poster)
    first.commit()

    assert poster.organization_id == organizations[0].id


def test_rows_cannot_be_saved_for_another_organization(session_for, organizations, posters):
    first = session_for(organizations[0])
    second_id = organizations[1].id

    first.add(Poster(organization_id=second_id, name="Cy", reddit_username="cy_1"))
    with pytest.raises(OrganizationScopeError):
        first.flush()
    first.rollback()

    first.scalars(select(Poster)).one().organization_id = second_id
    with pytest.raises(OrganizationScopeError):
        first.flush()
    first.rollback()

    with pytest.raises(OrganizationScopeError):
        first.execute(
            insert(Poster).values(organization_id=second_id, name="Cy", reddit_username="cy_1")
        )


def test_session_without_an_organization_is_refused(database, organizations):
    with Session(database) as plain:
        with pytest.raises(OrganizationScopeError):
            plain.scalars(select(Poster)).all()
        plain.add(Poster(organization_id=organizations[0].id, name="Cy", reddit_username="cy_1"))
        with pytest.raises(OrganizationScopeError):
            plain.flush()


def test_reddit_username_is_unique_within_an_organization_only(session_for, organizations, posters):
    second = session_for(organizations[1])
    second.add(Poster(name="Other Ann", reddit_username="ann"))
    second.commit()

    second.add(Poster(name="Same Ann", reddit_username="ANN"))
    with pytest.raises(IntegrityError):
        second.flush()


def test_a_person_can_have_different_roles_in_two_organizations(
    session, session_for, organizations
):
    user = User(email="ann@example.com", hashed_password="x")
    session.add(user)
    session.flush()
    for organization, roles in zip(
        organizations, ([Role.OWNER], [Role.REVIEWER, Role.PUBLISHER]), strict=True
    ):
        session.add(
            OrganizationMember(organization_id=organization.id, user_id=user.id, roles=roles)
        )
    session.commit()

    member = session_for(organizations[1]).scalars(select(OrganizationMember)).one()
    assert member.roles == [Role.REVIEWER, Role.PUBLISHER]


@pytest.mark.parametrize("roles", [[], ["king"]])
def test_invalid_roles_are_rejected(session, organizations, roles):
    user = User(email="ann@example.com", hashed_password="x")
    session.add(user)
    session.flush()
    session.add(
        OrganizationMember(organization_id=organizations[0].id, user_id=user.id, roles=roles)
    )
    with pytest.raises(IntegrityError):
        session.flush()
