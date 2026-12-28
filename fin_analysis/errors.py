from __future__ import annotations


class FinAnalysisError(Exception):
    """An anticipated failure whose message is safe to show to callers.

    ``code`` is stable and machine-readable: BAD_INPUT, NO_API_KEY,
    INVALID_API_KEY, PLAN_REQUIRED, RATE_LIMITED, NETWORK_ERROR, PROVIDER_ERROR, NOT_COLLECTED,
    NO_DATA, BAD_CONFIG, SKILL_MODIFIED, WRITE_FAILED.
    """

    def __init__(self, message: str, code: str):
        super().__init__(message)
        self.code = code
