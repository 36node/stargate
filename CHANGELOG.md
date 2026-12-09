# Changelog

## [0.6.0](https://github.com/36node/stargate/compare/stargate-v0.5.0...stargate-v0.6.0) (2026-12-09)


### Features

* **next-stargate:** add permission checks and client permission context ([#113](https://github.com/36node/stargate/issues/113)) ([370ab69](https://github.com/36node/stargate/commit/370ab69d557744f650535c78200cb2daa1a30aa3))

## [0.5.0](https://github.com/36node/stargate/compare/stargate-v0.4.0...stargate-v0.5.0) (2026-12-09)


### Features

* accept Bearer access tokens and sign with ES256 ([#111](https://github.com/36node/stargate/issues/111)) ([d1e83bb](https://github.com/36node/stargate/commit/d1e83bbb592838c20aeda267ba766a7ca2ac3f03))

## [0.4.0](https://github.com/36node/stargate/compare/stargate-v0.3.1...stargate-v0.4.0) (2026-12-09)


### ⚠ BREAKING CHANGES

* (1) AUTH_SESSION_TTL is now an idle timeout: a session stays valid as long as it is refreshed within the TTL, with no absolute lifetime. (2) next-stargate no longer asks Stargate on every read, so sign-out elsewhere, password changes and account deactivation take effect after at most one access token lifetime (AUTH_ACCESS_TOKEN_TTL). (3) next-stargate apps must add a proxy.ts that calls stargate().proxy(request); without it, Server Components cannot persist a refreshed session and refresh on every request.

### Features

* slide session expiry on refresh and verify sessions locally ([82dadf4](https://github.com/36node/stargate/commit/82dadf436059f2e36423548d931d4e65dd49c424))


### Bug Fixes

* **chart:** share migration database environment and configure retries ([#106](https://github.com/36node/stargate/issues/106)) ([c91705e](https://github.com/36node/stargate/commit/c91705ef481c9e59c6b55ea6d48519bcdbd4f382))


### Performance Improvements

* shrink Stargate runtime Docker image ([#107](https://github.com/36node/stargate/issues/107)) ([9ddb6b0](https://github.com/36node/stargate/commit/9ddb6b069c23d3802cab4d5df703b552c75a790a))

## [0.3.1](https://github.com/36node/stargate/compare/stargate-v0.3.0...stargate-v0.3.1) (2026-12-08)


### Bug Fixes

* keep legacy package deprecation out of release publishing ([9864cfb](https://github.com/36node/stargate/commit/9864cfb98cc69fe30cfa56522578bf35b63b7a93))
