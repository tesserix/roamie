import json
import os
import re
import sys
from collections.abc import Mapping
from typing import Protocol


class Boundary(Protocol):
    def account_id(self) -> str: ...

    def parameter(self, name: str) -> tuple[str, str]: ...

    def secret(self, arn: str) -> str: ...


SECRET_ENV = frozenset(
    {
        "PGPASSWORD",
        "PGUSER",
        "PLACES_API_KEY",
        "RESEND_API_KEY",
        "EMAIL_RECIPIENT_ALLOWLIST",
        "SWAGGER_ALLOWED_EMAILS",
        "SWAGGER_SESSION_KEY",
    }
)


def resolve_environment(env: Mapping[str, str], boundary: Boundary) -> dict[str, str]:
    if (
        env.get("ROAMIE_STAGE") != "development"
        or env.get("AWS_REGION") != "ap-south-1"
    ):
        raise ValueError("development in ap-south-1 is required")
    if boundary.account_id() != "737498657979":
        raise ValueError("development account is required")
    raw: object = json.loads(env.get("SSM_PARAMETERS", "{}"))
    if not isinstance(raw, dict):
        raise ValueError("parameter map must be an object")
    parameters: dict[str, str] = {}
    for key, name in raw.items():
        if key not in SECRET_ENV or not isinstance(name, str):
            raise ValueError("unsupported secret environment name")
        shared_resend = key == "RESEND_API_KEY" and re.fullmatch(
            r"arn:aws:secretsmanager:ap-south-1:737498657979:secret:/shared/development/resend/api-key-[A-Za-z0-9]{6}",
            name,
        )
        if not shared_resend and not re.fullmatch(
            r"/roamie/development/[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*", name
        ):
            raise ValueError("parameter must belong to Roamie development")
        parameters[key] = name
    resolved = dict(env)
    resolved.pop("SSM_PARAMETERS", None)
    for key, name in parameters.items():
        if name.startswith("arn:aws:secretsmanager:"):
            kind, value = "SecureString", boundary.secret(name)
        else:
            kind, value = boundary.parameter(name)
        if kind != "SecureString" or not value:
            raise ValueError("a nonempty SecureString parameter is required")
        resolved[key] = value
    return resolved


class AwsBoundary:
    def __init__(self) -> None:
        import boto3
        from botocore.config import Config

        config = Config(
            connect_timeout=3, read_timeout=5, retries={"total_max_attempts": 2}
        )
        self.sts = boto3.client("sts", region_name="ap-south-1", config=config)
        self.ssm = boto3.client("ssm", region_name="ap-south-1", config=config)
        self.secrets = boto3.client(
            "secretsmanager", region_name="ap-south-1", config=config
        )

    def account_id(self) -> str:
        return self.sts.get_caller_identity()["Account"]

    def parameter(self, name: str) -> tuple[str, str]:
        parameter = self.ssm.get_parameter(Name=name, WithDecryption=True)["Parameter"]
        return parameter.get("Type", ""), parameter.get("Value", "")

    def secret(self, arn: str) -> str:
        return str(self.secrets.get_secret_value(SecretId=arn).get("SecretString", ""))


def main() -> None:
    try:
        if sys.argv[1:] == ["init-db"]:
            from .database import main as initialize_database

            initialize_database()
            return
        env = resolve_environment(os.environ, AwsBoundary())
        os.execve("/app/roamie-api", ["/app/roamie-api", *sys.argv[1:]], env)
    except Exception:
        # SDK exceptions can include response details; never emit them at this boundary.
        print(
            "Roamie AWS bootstrap failed; verify identity and parameter access",
            file=sys.stderr,
        )
        raise SystemExit(1) from None
