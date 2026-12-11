from export_zitadel_links import rows


def test_keeps_only_google_and_apple_links_for_requested_accounts():
    links = {
        "u1": [
            {"idpId": "386381087862948767", "userId": "g-1"},
            {"idpId": "389173155337339395", "userId": "a-1"},
            {"idpId": "unknown", "userId": "x-1"},
            {"idpId": "386381087862948767", "userId": ""},
        ],
        "u2": [],
    }
    assert list(rows(["u1", "u2"], links.__getitem__)) == [
        ("google", "g-1", "u1"),
        ("apple", "a-1", "u1"),
    ]
