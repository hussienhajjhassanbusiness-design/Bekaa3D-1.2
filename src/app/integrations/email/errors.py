class EmailSendError(Exception):
    """A send that failed but may succeed later: the outbox retries it with backoff.

    The message is written by this package from the status code and the provider's
    error *name*, never from a request or response body, so it cannot carry a token
    or a key. The outbox scrubs payload values from it as a second line of defence."""


class PermanentEmailError(EmailSendError):
    """A send that will fail the same way every time (a malformed recipient, a template
    nobody wrote): retrying five times only delays the failure, so the outbox marks the
    row failed at once."""


class EmailConfigurationError(RuntimeError):
    """The email settings cannot work. Raised by the factory, so the worker refuses to
    start; the API logs it and reports it on /health/ready instead of refusing."""
