# Demo storefront: search service using the Flagsmith Python SDK against a self-hosted instance.
import os

from flagsmith import Flagsmith

flagsmith = Flagsmith(
    environment_key=os.environ.get("FLAGSMITH_ENVIRONMENT_KEY", ""),
    api_url=os.environ.get("FLAGSMITH_API_URL", "http://localhost:8000/api/v1/"),
)


def search(query: str, user_id: str) -> list[str]:
    flags = flagsmith.get_identity_flags(user_id)
    if flags.is_feature_enabled("ai_search"):
        return semantic_search(query)
    return keyword_search(query)


def semantic_search(query: str) -> list[str]:
    return [f"semantic:{query}"]


def keyword_search(query: str) -> list[str]:
    return [f"keyword:{query}"]
