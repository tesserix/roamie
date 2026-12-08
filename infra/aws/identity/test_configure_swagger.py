import base64
from types import SimpleNamespace

import pytest

from configure_swagger import PREFIX, configure


class SSM:
    class Missing(Exception):
        pass

    exceptions = SimpleNamespace(
        ParameterNotFound=Missing, ParameterAlreadyExists=RuntimeError
    )

    def __init__(self):
        self.values = {}
        self.reads = []

    def get_parameter(self, *, Name, WithDecryption):
        self.reads.append((Name, WithDecryption))
        if Name not in self.values:
            raise self.Missing()
        return {
            "Parameter": {"Type": "SecureString", "Value": "encrypted-not-decrypted"}
        }

    def put_parameter(self, *, Name, Type, Value, Overwrite):
        assert Type == "SecureString"
        assert Overwrite or Name not in self.values
        self.values[Name] = Value


class Session:
    def __init__(self, account="737498657979"):
        self.account = account
        self.ssm = SSM()
        self.clients = []

    def client(self, name):
        self.clients.append(name)
        if name == "sts":
            return SimpleNamespace(
                get_caller_identity=lambda: {"Account": self.account}
            )
        return self.ssm


def test_reconfiguration_preserves_signing_key_without_decrypting_it(capsys):
    session = Session()
    configure(session, ["owner@example.com", "colleague@example.com"])
    key = session.ssm.values[PREFIX + "session-key"]
    assert len(base64.urlsafe_b64decode(key + "=")) == 32
    configure(session, ["owner@example.com", "replacement@example.com"])
    assert session.ssm.values[PREFIX + "session-key"] == key
    assert session.ssm.reads == [(PREFIX + "session-key", False)] * 2
    assert "replacement@example.com" in session.ssm.values[PREFIX + "allowed-emails"]
    assert capsys.readouterr().out == ""


def test_wrong_account_cannot_read_or_change_parameters():
    session = Session("111111111111")
    with pytest.raises(ValueError):
        configure(session, ["owner@example.com", "colleague@example.com"])
    assert session.clients == ["sts"]
    assert not session.ssm.values


@pytest.mark.parametrize(
    "emails",
    [
        [],
        ["owner@example.com"],
        ["owner@example.com", "OWNER@example.com"],
        [" owner@example.com", "colleague@example.com"],
    ],
)
def test_invalid_policy_is_refused_before_aws_access(emails):
    session = Session()
    with pytest.raises(ValueError):
        configure(session, emails)
    assert not session.clients
