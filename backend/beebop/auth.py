import hashlib
import os
from dataclasses import dataclass
from functools import lru_cache

import jwt
from fastapi import HTTPException, Request

from .data import Login, audit

ROLES = {"viewer", "reviewer", "admin"}
AUDIO_COOKIE = "__Secure-beebop-audio"
AUDIO_PATH = "/api/audio"


@dataclass(frozen=True)
class User:
    subject: str
    name: str
    roles: frozenset[str]
    session: str

    @property
    def can_edit(self):
        return bool(self.roles & {"admin", "reviewer"})


@lru_cache
def jwks():
    return jwt.PyJWKClient(os.environ["OIDC_JWKS_URL"], timeout=5)


def verify(token):
    try:
        key = jwks().get_signing_key_from_jwt(token).key
        claims = jwt.decode(
            token, key, algorithms=["RS256"], issuer=os.environ["OIDC_ISSUER"],
            audience=os.environ.get("OIDC_AUDIENCE", "beebop"),
            options={"require": ["exp", "iat", "sub", "iss", "aud"]},
        )
    except jwt.PyJWKClientConnectionError as error:
        raise HTTPException(503, "Sign-in verification is temporarily unavailable") from error
    except jwt.PyJWTError as error:
        raise HTTPException(401, "Sign in to Beebop to continue") from error
    if claims.get("azp") != os.environ.get("OIDC_CLIENT_ID", "beebop") or claims.get("typ") != "Bearer":
        raise HTTPException(401, "Invalid Beebop access token")
    if str(claims.get("acr")) != os.environ.get("OIDC_REQUIRED_ACR", "2"):
        raise HTTPException(403, "Complete multi-factor sign-in to continue")
    roles = frozenset(claims.get("realm_access", {}).get("roles", [])) & ROLES
    if not roles:
        raise HTTPException(403, "Your account needs a Beebop role")
    subject = claims["sub"]
    session_id = claims.get("sid") or claims.get("session_state") or str(claims["iat"])
    session_key = hashlib.sha256(f"{subject}:{session_id}".encode()).hexdigest()
    return User(subject, claims.get("preferred_username", subject), roles, session_key)


def bearer(request: Request):
    scheme, _, token = request.headers.get("Authorization", "").partition(" ")
    if scheme.lower() != "bearer" or not token:
        raise HTTPException(401, "Sign in to Beebop to continue")
    return token


def current_user(request: Request):
    return verify(bearer(request))


def editor(request: Request):
    user = current_user(request)
    if not user.can_edit:
        raise HTTPException(403, "A reviewer or admin role is required")
    return user


def admin(request: Request):
    user = current_user(request)
    if "admin" not in user.roles:
        raise HTTPException(403, "An admin role is required")
    return user


def audio_user(request: Request):
    token = request.cookies.get(AUDIO_COOKIE)
    return verify(token) if token else current_user(request)


def log_login(db, user):
    if db.get(Login, user.session) is None:
        from sqlalchemy.exc import IntegrityError

        try:
            with db.begin_nested():
                db.add(Login(id=user.session))
                audit(db, user.subject, "login", user.subject, name=user.name, roles=sorted(user.roles))
        except IntegrityError:
            if db.get(Login, user.session) is None:
                raise
