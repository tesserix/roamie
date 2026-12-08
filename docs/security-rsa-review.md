# SQLx unused RSA advisory review — 2026-12-08

Owner: Roamie maintainers. Next review: 2027-01-07 (30 days).

`RUSTSEC-2023-0071` concerns RSA private-key operations. SQLx 0.8.6 includes
its optional MySQL driver's RSA dependency in Cargo.lock even though this
application enables only PostgreSQL with default features disabled.

Review command actually run:

```sh
cargo tree --locked --workspace --all-features --target all --edges normal,build,dev --prefix none
```

No `rsa` package appears in the resolved graph. The API has no MySQL connection
path or enabled MySQL driver. The existing exception is renewed for 30 days
after this reachability review, without ignoring any additional advisory or
disabling the graph check. CI must still fail immediately if RSA becomes
reachable, and must fail after the new review deadline. A SQLx dependency change
requires re-review; renewal does not establish that RSA itself is fixed.

The independent webpki-roots patched-version check was also run and passed.
