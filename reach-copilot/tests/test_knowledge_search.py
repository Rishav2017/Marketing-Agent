import uuid

import pytest

from reach_copilot.knowledge.models import KnowledgeChunk, KnowledgeSource, KnowledgeVersion
from reach_copilot.knowledge.search import find_passages
from reach_copilot.providers.fakes import FakeEmbeddings
from reach_copilot.tenancy import OrganizationScopeError

EMBEDDINGS = FakeEmbeddings()


@pytest.fixture
def add(session):
    def add_source(organization, *texts, model="fake", url=None):
        source = KnowledgeSource(
            organization_id=organization.id,
            kind="web_page" if url else "file",
            category="faq",
            name="Guide",
            url=url,
            content_key=uuid.uuid4().hex,
            original=None if url else b"x",
            size_bytes=None if url else 1,
        )
        session.add(source)
        session.flush()
        version = KnowledgeVersion(organization_id=organization.id, source_id=source.id)
        session.add(version)
        session.flush()
        session.add_all(
            KnowledgeChunk(
                organization_id=organization.id,
                version_id=version.id,
                position=position,
                heading="Help",
                page=position + 1,
                text=text,
                embedding_model=model,
                embedding=vector,
            )
            for position, (text, vector) in enumerate(
                zip(texts, EMBEDDINGS.embed(texts), strict=True)
            )
        )
        session.commit()
        return source

    return add_source


def test_the_best_passage_comes_first_with_its_source(add, organizations, session_for):
    first = organizations[0]
    source = add(
        first, "Refunds take five days.", "We have an office in Pune.", url="https://acme.com/"
    )

    passages = find_passages(session_for(first), EMBEDDINGS, "How long do refunds take?")

    best = passages[0]
    assert best.text == "Refunds take five days."
    assert (best.source_id, best.source_name, best.url) == (
        source.id,
        "Guide",
        "https://acme.com/",
    )
    assert (best.heading, best.page) == ("Help", 1)
    assert 1 >= best.score > passages[1].score
    assert len(find_passages(session_for(first), EMBEDDINGS, "refunds", limit=1)) == 1


@pytest.mark.parametrize("with_keywords", [False, True])
def test_only_the_sessions_organization_is_searched(
    add, organizations, session, session_for, with_keywords
):
    first, second = organizations
    add(first, "Our refunds policy")
    add(second, *[f"Refunds take {days} days" for days in range(60)])
    options = {"with_keywords": with_keywords}

    found = find_passages(session_for(first), EMBEDDINGS, "Refunds take 5 days", **options)

    assert [passage.text for passage in found] == ["Our refunds policy"]
    with pytest.raises(OrganizationScopeError):
        find_passages(session, EMBEDDINGS, "Refunds", **options)


def test_keywords_lift_a_rare_word(add, organizations, session_for):
    first = organizations[0]
    question = "What does it mean when the app shows me error E4021?"
    lookalikes = [f"What it means when the app shows me a message {n}" for n in range(20)]
    add(first, *lookalikes, "E4021: the card was declined.")

    def found(**options):
        passages = find_passages(session_for(first), EMBEDDINGS, question, **options)
        return "E4021: the card was declined." in [passage.text for passage in passages]

    assert not found(with_keywords=False)
    assert found()


def test_vectors_of_another_model_are_not_compared(add, organizations, session_for):
    first = organizations[0]
    add(first, "Refunds take five days.", model="older")

    assert find_passages(session_for(first), EMBEDDINGS, "Refunds") == []


@pytest.mark.parametrize("question", ["", "  ", "\0", "' & | !:* <->", "the", "नमस्ते", "x " * 9000])
def test_any_question_is_safe(add, organizations, session_for, question):
    first = organizations[0]
    add(first, "Refunds take five days.")

    assert len(find_passages(session_for(first), EMBEDDINGS, question)) <= 1
