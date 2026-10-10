"""Invoice issuance. Structured logs, correlation ids, no secrets and no personal data."""
import logging
import uuid

log = logging.getLogger("billing.invoice")


def issue(account_id: str, period: str, *, correlation_id: str | None = None) -> dict:
    correlation_id = correlation_id or str(uuid.uuid4())
    log.info("invoice.issue.started", extra={"correlation_id": correlation_id,
                                             "account_id": account_id, "period": period})
    try:
        total_minor, currency = _price(account_id, period)
    except TimeoutError:
        log.warning("invoice.issue.failed", extra={"correlation_id": correlation_id,
                                                   "reason": "tax_provider_timeout"})
        raise
    return {"account_id": account_id, "total_minor": total_minor, "currency": currency}


def _price(account_id: str, period: str) -> tuple[int, str]:
    raise NotImplementedError
