import json

import pytest

from roamie_aws_bootstrap import resolve_environment


class Boundary:
    def __init__(
        self, account: str = "737498657979", kind: str = "SecureString"
    ) -> None:
        self.account = account
        self.kind = kind
        self.reads: list[str] = []

    def account_id(self) -> str:
        return self.account

    def parameter(self, name: str) -> tuple[str, str]:
        self.reads.append(name)
        return self.kind, "synthetic-not-a-real-secret"


def config() -> dict[str, str]:
    return {
        "ROAMIE_STAGE": "development",
        "AWS_REGION": "ap-south-1",
        "SSM_PARAMETERS": json.dumps(
            {"PGPASSWORD": "/roamie/development/db/runtime-password"}
        ),
    }


def test_only_named_secrets_enter_child_environment() -> None:
    boundary = Boundary()
    original = config()
    resolved = resolve_environment(original, boundary)
    assert resolved["PGPASSWORD"] == "synthetic-not-a-real-secret"
    assert boundary.reads == ["/roamie/development/db/runtime-password"]
    assert "PGPASSWORD" not in original
    assert "SSM_PARAMETERS" not in resolved


@pytest.mark.parametrize("account", ["838547582458", "916521377677", "unknown"])
def test_wrong_account_cannot_read_any_secret(account: str) -> None:
    boundary = Boundary(account)
    with pytest.raises(ValueError):
        resolve_environment(config(), boundary)
    assert boundary.reads == []


@pytest.mark.parametrize(
    "key,value", [("ROAMIE_STAGE", "production"), ("AWS_REGION", "us-east-1")]
)
def test_wrong_stage_or_region_is_rejected(key: str, value: str) -> None:
    env = config()
    env[key] = value
    boundary = Boundary()
    with pytest.raises(ValueError):
        resolve_environment(env, boundary)
    assert boundary.reads == []


@pytest.mark.parametrize(
    "mapping",
    [
        {"PGPASSWORD": "/roamie/production/db/runtime-password"},
        {"PGPASSWORD": "/roamie/development/../production/key"},
        {"PGPASSWORD": "/another/development/key"},
        {"PATH": "/roamie/development/key"},
        {"AWS_ACCESS_KEY_ID": "/roamie/development/key"},
        {"PGPASSWORD": 7},
        ["PGPASSWORD"],
    ],
)
def test_invalid_maps_are_rejected_before_reading_values(mapping: object) -> None:
    env = config()
    env["SSM_PARAMETERS"] = json.dumps(mapping)
    boundary = Boundary()
    with pytest.raises(ValueError):
        resolve_environment(env, boundary)
    assert boundary.reads == []


def test_plaintext_parameters_are_refused() -> None:
    with pytest.raises(ValueError):
        resolve_environment(config(), Boundary(kind="String"))
