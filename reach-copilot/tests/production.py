"""Valid production settings. Add each new required setting here, for all tests at once."""

PRODUCTION = {
    "environment": "production",
    "session_secret": "x" * 32,
    # Nothing listens here, so a test cannot reach a real service by mistake.
    "database_url": "postgresql+psycopg://reach:reach@127.0.0.1:1/reach",
    "web_url": "https://app.example.com",
    "redis_url": "redis://127.0.0.1:1/0",
    "trusted_proxies": "10.0.0.0/8",
    "llm_provider": "anthropic",
    "anthropic_api_key": "test-anthropic-key",
    "embedding_provider": "voyage",
    "voyage_api_key": "test-voyage-key",
}
