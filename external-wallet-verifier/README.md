# External Wallet Evidence Bridge (Opt-In Local Stack Fixture)

> **TEST FIXTURE ONLY:** This service is an opt-in Local Stack companion profile for testing external-wallet-to-Concordium identity handoff flows (EUDI PID SD-JWT VC, Google Wallet mDL, Apple Wallet mDL) against a local node and test IDP. It contains **no production keys, trust anchors, or production DTS issuance policy**.

## Purpose

Demonstrates a deterministic, signed single-use evidence handoff boundary between an OpenID4VP / SD-JWT VC verifier and the local Concordium `identity-provider-service`:

1. Client creates a challenge bound to `(genesisHash, idObjectRequestHash, intendedSignerPublicKey, relyingPartyOrigin, profile)`.
2. Client presents an RFC 9901 SD-JWT VC (with holder KB-JWT) or synthetic OpenID4VP mDL presentation.
3. Bridge verifies the presentation, enforces required claims and rejects eligibility-only (`eudi-age-only`) evidence for native issuance, and issues a short-lived Ed25519 handoff JWT (`typ: ccd-ext-id-handoff+jwt`).
4. IDP-side consumer validates every binding and consumes the assertion atomically (idempotent on exact retry; rejects substituted requests, signer keys, wrong genesis, replay, or expiry).

## Usage

Default `docker compose up --detach` behavior is **completely unchanged**. To opt in:

```bash
docker compose --profile external-wallet-verifier up --detach
```

The bridge listens on `http://localhost:7022`:
- `GET /health`
- `GET /.well-known/jwks.json`
- `GET /api/v1/profiles`
- `POST /api/v1/challenges`
- `POST /api/v1/test-fixture/mint-sd-jwt`
- `POST /api/v1/verify-and-handoff`
- `POST /api/v1/idp-handoff/consume`

## Running Unit Tests (No Docker Required)

Requires Node.js >= 20 (zero external npm dependencies):

```bash
node --test external-wallet-verifier/test/handoff.test.mjs
```
