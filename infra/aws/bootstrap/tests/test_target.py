import boto3
import pytest

from roamie_aws_bootstrap import database


class Boundary:
    def account_id(self) -> str:
        return "737498657979"

    def parameter(self, name: str) -> tuple[str, str]:
        raise AssertionError("target checks must precede credential reads")


def test_retained_source_is_refused_before_creating_credential_clients(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(database, "AwsBoundary", Boundary)
    monkeypatch.setenv("ROAMIE_STAGE", "development")
    monkeypatch.setenv("AWS_REGION", "ap-south-1")
    monkeypatch.delenv("SSM_PARAMETERS", raising=False)
    monkeypatch.setenv(
        "PGHOST", "development-dbinstance.cjyq4ycy6k97.ap-south-1.rds.amazonaws.com"
    )
    monkeypatch.setenv(
        "SHARED_DB_ADMIN_SECRET_ARN",
        "arn:aws:secretsmanager:ap-south-1:737498657979:secret:synthetic-test-only",
    )

    def deny_clients(*args: object, **kwargs: object) -> None:
        raise AssertionError("retained source must not reach credential clients")

    monkeypatch.setattr(boto3, "client", deny_clients)
    with pytest.raises(ValueError, match="known shared development database"):
        database.main()


def test_parallel_host_reaches_the_administrator_secret_guard(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(database, "AwsBoundary", Boundary)
    monkeypatch.setenv("ROAMIE_STAGE", "development")
    monkeypatch.setenv("AWS_REGION", "ap-south-1")
    monkeypatch.delenv("SSM_PARAMETERS", raising=False)
    monkeypatch.setenv(
        "PGHOST",
        "development-shared-postgres.cjyq4ycy6k97.ap-south-1.rds.amazonaws.com",
    )
    monkeypatch.delenv("SHARED_DB_ADMIN_SECRET_ARN", raising=False)
    with pytest.raises(ValueError, match="development administrator secret"):
        database.main()
