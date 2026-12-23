"""FastAPI side of authentication: read the bearer token, verify it, inject the Principal (F8).

Authentication happens here, once, as a dependency. Authorization happens on the loaded object, in the
service (see app/projects/service.py): never on the URL path in a middleware.
"""
from __future__ import annotations

from typing import Annotated

from fastapi import Depends, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.errors import Unauthenticated
from app.security import Principal, TokenVerifier

bearer = HTTPBearer(auto_error=False, description="Access token issued by the identity provider")


async def current_principal(
    request: Request,
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer)],
) -> Principal:
    if credentials is None:
        raise Unauthenticated("send an Authorization: Bearer <token> header")
    verifier: TokenVerifier = request.state.token_verifier
    if verifier.may_block:  # a JWKS refresh is network I/O: keep it off the event loop (F3)
        return await run_in_threadpool(verifier.verify, credentials.credentials)
    return verifier.verify(credentials.credentials)


PrincipalDep = Annotated[Principal, Depends(current_principal)]
