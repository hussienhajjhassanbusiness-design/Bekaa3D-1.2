from enum import StrEnum


class UserRole(StrEnum):
    CUSTOMER = "customer"
    ADMIN = "admin"


class OAuthProvider(StrEnum):
    """V1 has one provider (VS-051); the table's CHECK lists the same values."""

    GOOGLE = "google"


class MfaMethod(StrEnum):
    """V1 defines exactly one method (database-design.md 5.6). It is still an
    enum rather than a bare column so adding WebAuthn later is a migration, not
    a hunt for every string literal that assumed TOTP."""

    TOTP = "totp"


class Governorate(StrEnum):
    """Lebanon's nine governorates (VS-026 Q2); addresses are Lebanese only (BR-071)."""

    AKKAR = "akkar"
    BAALBEK_HERMEL = "baalbek_hermel"
    BEIRUT = "beirut"
    BEQAA = "beqaa"
    KESERWAN_JBEIL = "keserwan_jbeil"
    MOUNT_LEBANON = "mount_lebanon"
    NABATIEH = "nabatieh"
    NORTH = "north"
    SOUTH = "south"


class GoogleRefusal(StrEnum):
    """Why a Google sign-in was refused; each value is also a frontend error code suffix."""

    UNVERIFIED_EMAIL = "unverified_email"
    ADMIN_NOT_ALLOWED = "admin_not_allowed"
    ACCOUNT_DISABLED = "account_disabled"
    OTHER_ACCOUNT_LINKED = "other_account_linked"
    STATE_INVALID = "state_invalid"
    TOKEN_INVALID = "token_invalid"
    REAUTH_MISMATCH = "reauth_mismatch"
