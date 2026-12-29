"""Fills the performance test's database with made-up organizations of realistic size.

`scripts/performance.py fill` calls this. docs/performance.md says why it is this much.

The small things, such as the profile, the policies and the knowledge base, are copies of the demo
organization. What grows with time is made here, with one statement for each table. IDs follow from
the organization, the table and a number, so one statement can point at the rows of another.
"""

import random
import uuid
from dataclasses import dataclass
from itertools import repeat
from typing import Any

from sqlalchemy import Connection, Engine, select, text

from reach_copilot.demo.base import ORGANIZATION_ID as DEMO
from reach_copilot.providers.fakes import FakeLLMClient
from reach_copilot.providers.llm import LLM
from reach_copilot.replies.judge import Judgement, Relevance, SentenceJudgement, Verdict
from reach_copilot.replies.models import ReplyDraft, ReplyProject, ReplyRevision
from reach_copilot.replies.service import verify_revision
from reach_copilot.tenancy import organization_session

DAYS = 365


@dataclass(frozen=True)
class Size:
    """What one organization has after a year."""

    name: str
    plan: str
    members: int
    threads: int
    projects: int  # threads with reply work, two drafts each; half get published
    queries: int
    communities: int
    questions: int
    searches: int  # a month; AI analyses are as many
    sources: int  # in the knowledge base, 50 passages each

    @property
    def id(self) -> uuid.UUID:
        return uuid.uuid5(DEMO, f"performance {self.name}")


# A year at the limits of the larger plan in usage/plans.toml: 10,000 AI analyses and 1,000 drafts
# a month allow about 100,000 scored threads and 6,000 threads with two drafts.
LARGEST = Size("Largest", "growth", 15, 100_000, 6_000, 150, 40, 50, 10_000, 100)
GROWTH = [
    Size(f"Growth {n}", "growth", 8, 20_000, 1_200, 60, 20, 50, 2_000, 30) for n in range(1, 4)
]
STARTER = [
    Size(f"Starter {n}", "starter", 3, 5_000, 300, 30, 10, 40, 500, 10) for n in range(1, 11)
]
SIZES = [LARGEST, *GROWTH, *STARTER]

# The first three are what the smallest team needs to do everything.
ROLES = [
    ["owner", "researcher", "reviewer", "publisher"],
    ["researcher", "publisher"],
    ["reviewer", "publisher"],
    ["admin"],
    ["analyst"],
]

COPIED = [
    "products",
    "competitors",
    "keywords",
    "search_queries",
    "subreddits",
    "policy_proposals",
    "subreddit_policies",
    "knowledge_sources",
    "knowledge_versions",
    "knowledge_chunks",
]
TEXTS = 2_000
SENTENCES = 12  # in each text
CURRENT_PROJECTS = 40

JUDGEMENT = Judgement(
    sentences=[
        SentenceJudgement(
            number=number,
            verdict=Verdict.NO_CLAIM,
            fact=None,
            quote="",
            sounds_like_an_advert=False,
            reason="",
        )
        for number in range(1, SENTENCES + 1)
    ],
    relevance=Relevance.ANSWERS,
    relevance_reason="",
)


def email(size: Size, member: int) -> str:
    return f"{size.name.lower().replace(' ', '-')}-{member}@example.com"


def fill(app: Engine, owner: Engine) -> None:
    with owner.begin() as connection:
        connection.execute(text(HELPERS))
        connection.execute(
            text("INSERT INTO perf_texts VALUES (:number, :text)"),
            [{"number": number, "text": body} for number, body in enumerate(made_up_texts())],
        )
    for size in SIZES:
        with owner.begin() as connection:
            add_organization(connection, size)
            values = {
                "org": size.id,
                "threads": size.threads,
                "projects": size.projects,
                "step": size.threads // size.projects,
                "queries": size.queries,
                "communities": size.communities,
                "questions": size.questions,
                "searches": size.searches,
                "sources": size.sources,
                "days": DAYS,
                "texts": TEXTS,
            }
            for statement in STATEMENTS:
                used = {name: value for name, value in values.items() if f":{name}" in statement}
                connection.execute(text(statement), used)
        verify_newest(app, size)
        print(f"{size.name}: {size.threads:,} threads", flush=True)
    with owner.connect().execution_options(isolation_level="AUTOCOMMIT") as connection:
        connection.execute(text("DROP TABLE perf_texts, perf_projects"))
        connection.execute(text("VACUUM ANALYZE"))


def add_organization(connection: Connection, size: Size) -> None:
    connection.execute(
        text(
            "INSERT INTO organizations (id, name, website_url, plan)"
            " VALUES (:id, :name, 'https://example.com', :plan)"
        ),
        {"id": size.id, "name": size.name, "plan": size.plan},
    )
    for number in range(size.members):
        connection.execute(
            text(ADD_MEMBER),
            {
                "org": size.id,
                "number": number,
                "email": email(size, number),
                "roles": ROLES[number % len(ROLES)],
                "demo": DEMO,
            },
        )
    for table in COPIED:
        columns = connection.execute(
            text(
                "SELECT column_name, data_type FROM information_schema.columns"
                " WHERE table_schema = 'public' AND table_name = :table AND is_generated = 'NEVER'"
            ),
            {"table": table},
        ).all()
        names = ", ".join(name for name, _ in columns)
        copies = ", ".join(copied(name, kind) for name, kind in columns)
        connection.execute(
            text(
                f"INSERT INTO {table} ({names}) SELECT {copies} FROM {table}"
                " WHERE organization_id = :demo"
            ),
            {"org": size.id, "demo": DEMO},
        )


def copied(column: str, kind: str) -> str:
    if column == "organization_id":
        return "CAST(:org AS uuid)"
    if column.endswith("_by_user_id"):
        return "perf_id(:org, 'user', 0)"
    # Rows of one copy keep pointing at each other.
    return f"md5(:org || CAST({column} AS text))::uuid" if kind == "uuid" else column


def verify_newest(engine: Engine, size: Size) -> None:
    """Real, current verifications, because the Studio does more work for those."""
    llm = LLM(FakeLLMClient(repeat(JUDGEMENT)), default_model="made-up-model")
    with organization_session(engine, size.id) as session:
        newest = (
            select(ReplyRevision.id)
            .join(ReplyDraft, ReplyDraft.id == ReplyRevision.draft_id)
            .join(ReplyProject, ReplyProject.id == ReplyDraft.project_id)
            .distinct(ReplyProject.created_at, ReplyDraft.id)
            .order_by(ReplyProject.created_at.desc(), ReplyDraft.id, ReplyRevision.number.desc())
            .limit(2 * CURRENT_PROJECTS)
        )
        for revision_id in session.scalars(newest).all():
            verify_revision(session, llm, revision_id)
            session.commit()


def made_up_texts() -> list[str]:
    """Replies of about 150 words that share few phrases, like those of different people."""
    choose = random.Random(1)
    syllables = [a + b for a in "bdfgklmnprst" for b in ("a", "e", "i", "o", "u", "an", "er")]
    words = ["".join(choose.choices(syllables, k=choose.randint(1, 3))) for _ in range(3_000)]
    texts = []
    for _ in range(TEXTS):
        sentences = [choose.choices(words, k=choose.randint(8, 16)) for _ in range(SENTENCES)]
        texts.append(" ".join(f"{' '.join(sentence).capitalize()}." for sentence in sentences))
    return texts


# Temporary helpers. One project in two is published, and those of the last days still wait.
HELPERS = """
CREATE OR REPLACE FUNCTION perf_id(org uuid, kind text, number bigint) RETURNS uuid
    LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$ SELECT md5(org::text || kind || number)::uuid $$;
CREATE TABLE perf_texts (number int PRIMARY KEY, text text NOT NULL);
CREATE TABLE perf_projects (
    k int PRIMARY KEY, thread uuid, at timestamptz, poster uuid, person uuid, state text
);
"""

ADD_MEMBER = """
WITH person AS (
    INSERT INTO users (id, email, hashed_password, is_active, is_superuser, is_verified)
    SELECT perf_id(:org, 'user', :number), :email, hashed_password, true, false, true
    FROM users WHERE email = 'demo-owner@example.com' RETURNING id
), member AS (
    INSERT INTO organization_members (id, organization_id, user_id, roles)
    SELECT perf_id(:org, 'member', :number), :org, id, :roles FROM person
)
INSERT INTO posters (id, organization_id, user_id, name, job_title, reddit_username, disclosure,
    account_age_days, account_karma, account_entered_on)
SELECT perf_id(:org, 'poster', :number), :org, person.id, 'Person ' || :number, p.job_title,
    'perf_' || :number, p.disclosure, 900, 2000, current_date
FROM person, posters p WHERE p.organization_id = :demo AND 'publisher' = ANY(:roles)
"""

STATEMENTS = [
    # Searches and subreddits beyond those of the demo.
    """
    INSERT INTO search_queries (id, organization_id, text, key, origin, active)
    SELECT perf_id(:org, 'query', n), :org, 'Best made-up tool ' || n || ' reddit',
        'best made-up tool ' || n || ' reddit', 'user', true
    FROM generate_series(0, :queries - 1) n
    """,
    """
    INSERT INTO subreddits (id, organization_id, text, key, origin, active)
    SELECT perf_id(:org, 'subreddit', n), :org, 'madeup_' || n, 'madeup_' || n, 'user', true
    FROM generate_series(4, :communities - 1) n
    """,
    "INSERT INTO discovery_settings (id, organization_id, paused)"
    " VALUES (gen_random_uuid(), :org, false)",
    # Oldest first, as they would arrive. Every :step-th one gets a reply project.
    """
    INSERT INTO discovered_threads (id, organization_id, created_at, updated_at, platform,
        external_id, url, community, title, snippet, posted_at, status, first_seen_at,
        last_seen_at, in_ranking, in_fresh, google_position, google_position_checked_at,
        entered_top_ten_at, score_total, is_opportunity, intent_type)
    SELECT perf_id(:org, 'thread', n), :org, at, at, 'reddit', 'perf' || n,
        'https://www.reddit.com/r/' || community || '/comments/perf' || n || '/', community,
        'Made-up question ' || n || ' about ' || topic || ' for a team of ' || n % 40,
        'We tried ' || topic || ' and a few other things, but customer ' || n % 997 || ' still'
        ' waits too long. What do you use, what does it cost, and what would you do differently?',
        at - make_interval(hours => (n % 900)::int),
        CASE WHEN n % :step = 0 THEN 'saved' WHEN n % 7 = 0 THEN 'dismissed' ELSE 'new' END,
        at, at + interval '6 days', n % 5 = 0, true,
        CASE WHEN n % 5 = 0 AND n % 3 > 0 THEN 1 + n % 10 END, CASE WHEN n % 5 = 0 THEN at END,
        CASE WHEN n % 50 = 0 THEN at END,
        CASE WHEN good THEN 40 + n * 7 % 60 ELSE 0 END, good,
        CASE WHEN good THEN (ARRAY['looking_to_buy', 'asking_for_recommendations',
            'comparing_alternatives', 'asking_how_to_solve_a_problem',
            'complaining_about_current_solution'])[1 + n * 11 % 5]
        ELSE (ARRAY['general_discussion', 'irrelevant'])[1 + n % 2] END
    FROM generate_series(1, :threads) n,
    LATERAL (SELECT now() - n * make_interval(secs => :days * 86400.0 / :threads) AS at,
        n % :step = 0 OR n * 13 % 10 < 3 AS good,
        (ARRAY['invoices', 'a shared inbox', 'refunds', 'night shifts', 'returns', 'handovers',
            'phone calls', 'saved replies', 'reports'])[1 + n * 17 % 9] AS topic,
        CASE WHEN n % :step = 0 OR n * 31 % :communities < 4 THEN
            (ARRAY['reachdemo_smallteams', 'reachdemo_founders', 'reachdemo_helpdesk',
                'reachdemo_freelance'])[1 + n / :step % 4]
        ELSE 'madeup_' || n * 31 % :communities END AS community) made
    ORDER BY n DESC
    """,
    # Two searches found each thread.
    """
    INSERT INTO thread_findings (id, organization_id, created_at, updated_at, thread_id, feed,
        query, query_key, position, first_seen_at, last_checked_at)
    SELECT perf_id(:org, 'finding', n * 2 + place), :org, at, at, perf_id(:org, 'thread', n),
        CASE WHEN place = 0 AND n % 5 = 0 THEN 'ranking' ELSE 'fresh' END,
        'Best made-up tool ' || query || ' reddit', 'best made-up tool ' || query || ' reddit',
        CASE WHEN n % 3 > 0 THEN 1 + n % 10 END, at, at
    FROM generate_series(1, :threads) n, generate_series(0, 1) place,
    LATERAL (SELECT now() - n * make_interval(secs => :days * 86400.0 / :threads) AS at,
        (n * 7 + place * (1 + n % (:queries - 1))) % :queries AS query) made
    ORDER BY n DESC
    """,
    # Rankings are checked weekly. One thread in twenty of those stays on the first page.
    """
    INSERT INTO thread_position_checks (id, organization_id, finding_id, checked_at, position)
    SELECT gen_random_uuid(), :org, perf_id(:org, 'finding', n * 2),
        now() - make_interval(weeks => week), CASE WHEN n % 3 > 0 THEN 1 + (n + week) % 10 END
    FROM generate_series(5, :threads, 5) n, LATERAL generate_series(0,
        least(CASE WHEN n % 100 = 0 THEN 52 ELSE 4 END, n * 52 / :threads)::int) week
    """,
    """
    INSERT INTO thread_scores (id, organization_id, thread_id, intent_type, buyer_intent,
        product_relevance, problem_alignment, audience_fit, reason, model, prompt_version,
        based_on, assessed_at, total, is_opportunity, breakdown, rules_version, weights_version)
    SELECT gen_random_uuid(), :org, id, intent_type, 60, 60, 60, 60,
        'The author compares tools and says what they need. This sentence is made up.',
        'made-up-model', 1, 'snippet', first_seen_at, score_total, is_opportunity,
        '[{"dimension": "buyer_intent", "known": true, "rating": 60, "weight": 30,
           "contribution": 18},
          {"dimension": "product_relevance", "known": true, "rating": 60, "weight": 25,
           "contribution": 15}]', 1, 0
    FROM discovered_threads WHERE organization_id = :org
    """,
    "TRUNCATE perf_projects",
    """
    INSERT INTO perf_projects
    SELECT k, perf_id(:org, 'thread', k * :step), at, poster.id, poster.user_id,
        CASE WHEN k % 2 = 0 AND at < now() - interval '1 day' THEN 'tracked'
            WHEN k % 10 = 1 THEN CASE WHEN at > now() - interval '14 days' THEN 'pending'
                ELSE 'ended' END
            WHEN k % 10 = 3 THEN CASE WHEN at > now() - interval '5 days' THEN 'approved'
                ELSE 'sent_back' END
            ELSE 'drafted' END
    FROM generate_series(1, :projects) k
    JOIN (SELECT id, user_id, row_number() OVER (ORDER BY name) - 1 AS place, count(*) OVER () AS n
        FROM posters WHERE organization_id = :org) poster ON poster.place = k % poster.n,
    LATERAL (SELECT now() - k * :step * make_interval(secs => :days * 86400.0 / :threads)
        + interval '1 hour' AS at) made
    """,
    """
    INSERT INTO reply_projects (id, organization_id, created_at, updated_at, thread_id, poster_id)
    SELECT perf_id(:org, 'project', k), :org, at, at, thread, poster FROM perf_projects
    ORDER BY k DESC
    """,
    # Deleted after 90 days, together with the research and the verifications.
    """
    INSERT INTO thread_content (id, organization_id, thread_id, post, comments, added_at, delete_at)
    SELECT gen_random_uuid(), :org, thread, t.text || t.text, repeat(t.text || E'\\n\\n', 6), at,
        at + interval '90 days'
    FROM perf_projects JOIN perf_texts t ON t.number = k * 7 % :texts
    WHERE at > now() - interval '90 days'
    """,
    """
    INSERT INTO reply_passages (id, organization_id, project_id, source_id, chunk_id, heading, page,
        text, given_at)
    SELECT gen_random_uuid(), :org, perf_id(:org, 'project', k), v.source_id, c.id, c.heading,
        c.page, c.text, at
    FROM perf_projects, knowledge_chunks c JOIN knowledge_versions v ON v.id = c.version_id
    WHERE c.organization_id = :org
    """,
    """
    INSERT INTO thread_research (id, organization_id, project_id, findings, model, prompt_version)
    SELECT gen_random_uuid(), :org, perf_id(:org, 'project', k), jsonb_build_object(
        'question', 'Which tool is best for a small team?', 'question_quote', null,
        'pain_point', 'Customers wait too long.', 'pain_point_quote', null,
        'points_to_cover', jsonb_build_array('Say who should answer first.', 'Name a drawback.'),
        'relevant_facts', '[]'::jsonb, 'product_fits', false,
        'product_fit_reason', 'Nothing in the facts says so.',
        'recommended_approach', 'Answer the question first. Then name one drawback.'),
        'made-up-model', 1
    FROM perf_projects WHERE at > now() - interval '90 days'
    """,
    """
    INSERT INTO reply_drafts (id, organization_id, created_at, updated_at, project_id, kind)
    SELECT perf_id(:org, 'draft', k * 2 + place), :org, at, at, perf_id(:org, 'project', k),
        (ARRAY['answer', 'comparison'])[place + 1]
    FROM perf_projects, generate_series(0, 1) place ORDER BY k DESC
    """,
    # Three versions of the first draft and two of the second.
    """
    INSERT INTO reply_revisions (id, organization_id, created_at, draft_id, number, change, text,
        repeats_thread, sources, problems, created_by_user_id, model, prompt_version)
    SELECT perf_id(:org, 'revision', k * 10 + place * 5 + number), :org,
        at + make_interval(mins => number), perf_id(:org, 'draft', k * 2 + place), number,
        CASE WHEN number = 1 THEN 'drafted' ELSE 'edited' END, t.text, false, '[]', '[]', person,
        CASE WHEN number = 1 THEN 'made-up-model' END, CASE WHEN number = 1 THEN 1 END
    FROM perf_projects, generate_series(0, 1) place, LATERAL generate_series(1, 3 - place) number,
    LATERAL (SELECT text FROM perf_texts WHERE perf_texts.number = (k * 2 + place) % :texts) t
    ORDER BY k DESC
    """,
    """
    INSERT INTO reply_approvals (id, organization_id, created_at, updated_at, project_id, draft_id,
        revision_id, status, submitted_by_user_id, approved_at, approved_by_user_id, text,
        fingerprint, outcome, poster_id, poster_name, reddit_username, disclosure,
        mentions_product, opened_at, published_at, comment, end_reason, closed_at)
    SELECT perf_id(:org, 'approval', k), :org, at, at, perf_id(:org, 'project', k),
        perf_id(:org, 'draft', k * 2), perf_id(:org, 'revision', k * 10 + 3), state, person,
        at + ok * interval '2 hours', CASE WHEN ok = 1 THEN person END,
        CASE WHEN ok = 1 THEN t.text END,
        CASE WHEN ok = 1 THEN encode(sha256(convert_to(t.text, 'UTF8')), 'hex') END,
        CASE WHEN ok = 1 THEN 'pass' END, CASE WHEN ok = 1 THEN p.id END,
        CASE WHEN ok = 1 THEN p.name END, CASE WHEN ok = 1 THEN p.reddit_username END,
        CASE WHEN ok = 1 THEN p.disclosure END, CASE WHEN ok = 1 THEN k % 4 = 0 END,
        CASE WHEN state = 'tracked' THEN at + interval '5 hours' END,
        CASE WHEN state = 'tracked' THEN at + interval '5 hours' END,
        CASE WHEN state = 'sent_back' THEN 'Please answer the question first.' END,
        CASE WHEN state = 'ended' THEN 'edited' END,
        CASE WHEN state IN ('sent_back', 'ended') THEN at + interval '3 hours' END
    FROM perf_projects JOIN posters p ON p.id = poster
    JOIN perf_texts t ON t.number = k * 2 % :texts,
    LATERAL (SELECT CASE WHEN state IN ('tracked', 'approved') THEN 1 END AS ok) made
    WHERE state <> 'drafted' ORDER BY k DESC
    """,
    """
    INSERT INTO published_replies (id, organization_id, created_at, updated_at, approval_id,
        thread_id, platform, thread_external_id, thread_url, thread_title, community, text,
        fingerprint, outcome, disclosure, mentions_product, poster_id, poster_name,
        reddit_username, published_by_user_id, published_at, comment_id, url, status,
        status_checked_at, upvotes, upvotes_checked_at)
    SELECT perf_id(:org, 'published', k), :org, a.published_at, a.published_at, a.id, t.id,
        t.platform, t.external_id, t.url, t.title, t.community, a.text, a.fingerprint, a.outcome,
        a.disclosure, a.mentions_product, a.poster_id, a.poster_name, a.reddit_username, person,
        a.published_at, 'perf' || k, t.url || '_/perf' || k || '/',
        CASE WHEN k % 20 = 0 THEN 'unknown' WHEN k % 14 = 0 THEN 'removed' ELSE 'live' END,
        CASE WHEN k % 20 > 0 THEN a.published_at + interval '7 days' END,
        CASE WHEN k % 20 > 0 THEN k * 7 % 60 END,
        CASE WHEN k % 20 > 0 THEN a.published_at + interval '7 days' END
    FROM perf_projects JOIN reply_approvals a ON a.id = perf_id(:org, 'approval', k)
    JOIN discovered_threads t ON t.id = thread WHERE state = 'tracked' ORDER BY k DESC
    """,
    """
    INSERT INTO published_reply_checks (id, organization_id, published_reply_id, status, upvotes,
        checked_at, checked_by_user_id)
    SELECT gen_random_uuid(), :org, r.id, r.status, r.upvotes * day / 7,
        r.published_at + make_interval(days => day), r.published_by_user_id
    FROM published_replies r, unnest(ARRAY[1, 7]) day
    WHERE r.organization_id = :org AND r.status <> 'unknown'
    """,
    # One reply in three has a tagged link, which counts visits for three weeks.
    """
    INSERT INTO reply_results (id, organization_id, metric, published_reply_id, happened_on,
        amount, source, evidence)
    SELECT gen_random_uuid(), :org, metric, perf_id(:org, 'published', k), at::date + day,
        CASE WHEN metric = 'visits' THEN 3 + (k + day) % 9 ELSE 1 END, 'tagged_link', 'tagged_link'
    FROM perf_projects, generate_series(1, 21) day, unnest(ARRAY['visits', 'leads']) metric
    WHERE state = 'tracked' AND k % 6 = 0 AND at::date + day <= current_date
        AND (metric = 'visits' OR day % 10 = 0)
    """,
    """
    INSERT INTO reply_results (id, organization_id, metric, happened_on, amount, source, evidence)
    SELECT gen_random_uuid(), :org, 'leads', current_date - day, 2, 'by_hand', 'own_records'
    FROM generate_series(0, :days, 7) day
    """,
    # Fifty questions, three engines, every week. Gemini's answers are deleted after 30 days.
    """
    INSERT INTO ai_visibility_questions (id, organization_id, text, key)
    SELECT gen_random_uuid(), :org, 'Made-up buyer question ' || n || '?',
        'made-up buyer question ' || n || '?' FROM generate_series(1, :questions) n
    """,
    """
    INSERT INTO ai_visibility_runs (id, organization_id, created_at, week)
    SELECT perf_id(:org, 'run', week), :org, at, to_char(at AT TIME ZONE 'UTC', 'IYYY"-W"IW')
    FROM generate_series(0, 51) week,
    LATERAL (SELECT now() - make_interval(weeks => week) AS at) made
    """,
    """
    INSERT INTO ai_visibility_results (id, organization_id, run_id, engine, question,
        question_key, status, asked_at, model, answer, answer_deleted_at, citation_marks,
        searched_web, brand_mentioned, brand_position, brand_sentiment, competitors)
    SELECT perf_id(:org, 'answer', week * 1000 + n * 3 + e), :org, perf_id(:org, 'run', week),
        engine, 'Made-up buyer question ' || n || '?', 'made-up buyer question ' || n || '?',
        'answered', at, 'made-up-model', CASE WHEN NOT gone THEN t.text || t.text END,
        CASE WHEN gone THEN at + interval '30 days' END, '[]', engine <> 'gemini', named,
        CASE WHEN named THEN 1 END, CASE WHEN named THEN 'positive' ELSE 'none' END,
        '[{"name": "Demo Rival One", "mentioned": true, "position": 2},
          {"name": "Demo Rival Two", "mentioned": false, "position": null}]'
    FROM generate_series(0, 51) week, generate_series(1, :questions) n,
    unnest(ARRAY['chatgpt', 'perplexity', 'gemini']) WITH ORDINALITY engines (engine, e),
    LATERAL (SELECT now() - make_interval(weeks => week) AS at,
        engine = 'gemini' AND week > 4 AS gone, (week + n + e) % 3 = 0 AS named) made,
    LATERAL (SELECT text FROM perf_texts WHERE number = week * n % :texts) t
    """,
    """
    INSERT INTO ai_visibility_citations (id, organization_id, result_id, position, url, domain,
        own_site)
    SELECT gen_random_uuid(), :org, r.id, place, 'https://site' || site || '.example/page',
        'site' || site || '.example', false
    FROM (SELECT id, row_number() OVER (ORDER BY id) AS n FROM ai_visibility_results
        WHERE organization_id = :org AND engine <> 'gemini') r, generate_series(1, 5) place,
    LATERAL (SELECT (r.n * 13 + place * 7) % 400 AS site) made
    """,
    # What the plan counts, oldest first.
    """
    INSERT INTO usage_records (id, organization_id, created_at, operation, purpose, model,
        quantity, input_tokens, output_tokens, cost_usd, succeeded)
    SELECT gen_random_uuid(), :org, now() - n * make_interval(secs => 86400.0 * 30 / :searches / 2),
        CASE WHEN n % 2 = 0 THEN 'search' ELSE 'ai' END,
        CASE WHEN n % 2 = 1 THEN CASE WHEN n % 20 = 1 THEN 'drafting' ELSE 'classification' END END,
        'made-up-model', 1, 900, 120, 0.001, true
    FROM generate_series(:searches * 24, 0, -1) n
    """,
    """
    INSERT INTO audit_logs (id, organization_id, created_at, actor_user_id, actor_email, action,
        target_type, target_id, details)
    SELECT gen_random_uuid(), :org, at + make_interval(hours => step::int), person, u.email, action,
        'reply_approval', perf_id(:org, 'approval', k), jsonb_build_object('thread_id', thread,
            'draft_id', perf_id(:org, 'draft', k * 2), 'revision', 3, 'poster_id', poster,
            'fingerprint', repeat('0', 64), 'verification', 'pass')
            - CASE WHEN step = 1 THEN '{poster_id,fingerprint,verification}'::text[]
                ELSE '{}' END
    FROM perf_projects JOIN users u ON u.id = person, unnest(ARRAY['reply_submitted',
        'reply_approved', 'reply_opened', 'reply_published']) WITH ORDINALITY steps (action, step)
    WHERE state = 'tracked' ORDER BY k DESC
    """,
    # Five a day for each member, the newest twenty not read yet.
    """
    INSERT INTO notifications (id, organization_id, user_id, created_at, kind, payload, dedupe_key,
        read_at)
    SELECT gen_random_uuid(), :org, user_id, now() - n * interval '290 minutes',
        'opportunities_found', '{"count": 5}', n::text, CASE WHEN n > 20 THEN now() END
    FROM organization_members, generate_series(:days * 5, 1, -1) n WHERE organization_id = :org
    """,
    # Two scans a day, and the jobs that drafted.
    """
    INSERT INTO job_runs (id, organization_id, created_at, kind, status, attempts, deadline_at,
        started_at, finished_at)
    SELECT gen_random_uuid(), :org, at, (ARRAY['scan_rankings', 'find_fresh_threads',
        'prepare_reply'])[1 + n % 3], 'succeeded', 1, at + interval '1 hour', at,
        at + interval '1 minute'
    FROM generate_series(:days * 6, 1, -1) n,
    LATERAL (SELECT now() - n * interval '4 hours' AS at) made
    """,
    """
    INSERT INTO usage_active_days (id, organization_id, user_id, day)
    SELECT gen_random_uuid(), :org, user_id, current_date - day
    FROM organization_members, generate_series(1, :days) day
    WHERE organization_id = :org AND day % 7 < 5
    """,
    # Last, so that the passages above came from the demo's few.
    """
    INSERT INTO knowledge_sources (id, organization_id, kind, category, name, content_key,
        original, size_bytes)
    SELECT perf_id(:org, 'source', n), :org, 'text', category, 'Made-up document ' || n,
        md5(n::text) || md5(n::text), original, 100000
    FROM generate_series(1, :sources) n, (SELECT category, original FROM knowledge_sources
        WHERE organization_id = :org AND original IS NOT NULL LIMIT 1) example
    """,
    """
    INSERT INTO knowledge_versions (id, organization_id, source_id, status, attempts, indexed_at)
    SELECT perf_id(:org, 'version', n), :org, perf_id(:org, 'source', n), 'ready', 1, now()
    FROM generate_series(1, :sources) n
    """,
    """
    INSERT INTO knowledge_chunks (id, organization_id, version_id, position, text, embedding_model,
        embedding)
    SELECT gen_random_uuid(), :org, perf_id(:org, 'version', n), place, t.text, embedding_model,
        embedding
    FROM generate_series(1, :sources) n, generate_series(0, 49) place
    JOIN perf_texts t ON t.number = place * 31 % :texts,
    (SELECT embedding_model, embedding FROM knowledge_chunks WHERE organization_id = :org
        LIMIT 1) example
    """,
]


def newest_projects(connection: Any, size: Size, count: int) -> list[uuid.UUID]:
    """The threads of the newest reply projects, whose verifications are current."""
    rows = connection.execute(
        text(
            "SELECT thread_id FROM reply_projects WHERE organization_id = :org"
            " ORDER BY created_at DESC LIMIT :count"
        ),
        {"org": size.id, "count": count},
    )
    return [thread_id for (thread_id,) in rows]
