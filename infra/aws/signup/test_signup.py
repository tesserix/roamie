from datetime import UTC, datetime
from unittest import TestCase

from signup import QUERY, deliver


class Signups(TestCase):
    def test_accounts_insert_only(self):
        self.assertIn("entity_type='accounts'", QUERY)
        self.assertIn("operation='INSERT'", QUERY)
        self.assertIn("database_actor='roamie_app'", QUERY)
        self.assertNotIn("email", QUERY)
        self.assertIn("ORDER BY id", QUERY)

    def test_no_repeat_after_success(self):
        sent, saved = [], []
        event = (41, datetime(2026, 12, 23, tzinfo=UTC))
        deliver([event, event], 0, sent.append, saved.append)
        deliver([event], saved[-1], sent.append, saved.append)
        self.assertEqual(saved, [41])
        self.assertEqual(len(sent), 1)
        self.assertIn("#41", sent[0])
        self.assertIn("UTC", sent[0])

    def test_delivery_error_does_not_advance_checkpoint(self):
        def fail(_):
            raise RuntimeError("synthetic")

        saved = []
        with self.assertRaises(RuntimeError):
            deliver([(28, datetime.now(UTC))], 0, fail, saved.append)
        self.assertEqual(saved, [])

    def test_reject_foreign_workspace_and_redirect_hosts(self):
        from signup import post

        for host in ("hooks.slack.com.invalid", "hooks.slack.com"):
            with self.assertRaises(ValueError):
                post(f"https://{host}/services/TOTHER/APP/abcdefghijklmnopqr", "test")

    def test_slack_error_body_is_not_success(self):
        from unittest.mock import patch

        from signup import post

        with patch("signup.build_opener") as opener:
            response = opener.return_value.open.return_value.__enter__.return_value
            response.status = 200
            response.read.return_value = b"error"
            with self.assertRaises(RuntimeError):
                post(
                    "https://hooks.slack.com/services/T0B389964N6/APP/abcdefghijklmnopqr",
                    "test",
                )
