// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  ExternalWalletEvidenceBridge,
  issueSyntheticSdJwtPresentation,
} from '../src/handoff.mjs';

function setupBridge() {
  const issuerKeys = crypto.generateKeyPairSync('ed25519');
  const issuerPublicPem = issuerKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
  const issuerPrivatePem = issuerKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  let currentTime = 1_780_000_000;
  const bridge = new ExternalWalletEvidenceBridge({
    expectedGenesisHash: 'localnet-p10-test-genesis',
    trustedSdJwtIssuers: { 'https://test-pid-issuer.local': issuerPublicPem },
    now: () => currentTime,
  });
  return {
    bridge,
    issuerPrivatePem,
    advanceTime: (sec) => {
      currentTime += sec;
    },
  };
}

test('happy path: EUDI PID SD-JWT VC produces single-use signed handoff JWT and idempotent consume', () => {
  const { bridge, issuerPrivatePem } = setupBridge();
  const chRes = bridge.createChallenge({
    genesisHash: 'localnet-p10-test-genesis',
    idObjectRequestHash: 'req-hash-001',
    intendedSignerPublicKey: 'ed25519-signer-pub-alice',
    relyingPartyOrigin: 'https://demo.local',
    profile: 'eudi-pid-sd-jwt',
  });
  assert.equal(chRes.ok, true);

  const sdJwt = issueSyntheticSdJwtPresentation({
    issuerPrivateKeyPem: issuerPrivatePem,
    claims: {
      given_name: 'Alice',
      family_name: 'Example',
      birthdate: '1992-04-15',
      nationality: 'DK',
    },
    nonce: chRes.challenge.nonce,
    audience: 'https://demo.local',
    nowSec: 1_780_000_000,
  });

  const handoff = bridge.verifyAndIssueHandoff({
    challengeId: chRes.challenge.challengeId,
    sdJwt,
    expectedIntendedSignerPublicKey: 'ed25519-signer-pub-alice',
  });
  assert.equal(handoff.ok, true);
  assert.equal(handoff.payload.outcome, 'approved');
  assert.equal(handoff.protectedIdpAttributes.nationality, 'DK');

  // Consume once
  const c1 = bridge.consumeHandoffAssertion({
    handoffJwt: handoff.handoffJwt,
    expectedGenesisHash: 'localnet-p10-test-genesis',
    expectedIdObjectRequestHash: 'req-hash-001',
    expectedIntendedSignerPublicKey: 'ed25519-signer-pub-alice',
    expectedRelyingPartyOrigin: 'https://demo.local',
    expectedProfile: 'eudi-pid-sd-jwt',
  });
  assert.equal(c1.ok, true);
  assert.equal(c1.idempotentRetry, false);

  // Exact retry is idempotent (no duplicate issuance)
  const c2 = bridge.consumeHandoffAssertion({
    handoffJwt: handoff.handoffJwt,
    expectedGenesisHash: 'localnet-p10-test-genesis',
    expectedIdObjectRequestHash: 'req-hash-001',
    expectedIntendedSignerPublicKey: 'ed25519-signer-pub-alice',
    expectedRelyingPartyOrigin: 'https://demo.local',
    expectedProfile: 'eudi-pid-sd-jwt',
  });
  assert.equal(c2.ok, true);
  assert.equal(c2.idempotentRetry, true);
  assert.equal(c2.issuanceDecision.decisionId, c1.issuanceDecision.decisionId);
});

test('happy path: Google Wallet mDL OpenID4VP fixture produces valid handoff', () => {
  const { bridge } = setupBridge();
  const chRes = bridge.createChallenge({
    genesisHash: 'localnet-p10-test-genesis',
    idObjectRequestHash: 'req-hash-mdl-1',
    intendedSignerPublicKey: 'ed25519-signer-pub-bob',
    relyingPartyOrigin: 'https://demo.local',
    profile: 'google-mdl-openid4vp',
  });
  assert.equal(chRes.ok, true);

  const handoff = bridge.verifyAndIssueHandoff({
    challengeId: chRes.challenge.challengeId,
    syntheticMdlEvidence: {
      nonce: chRes.challenge.nonce,
      audience: 'https://demo.local',
      claims: {
        given_name: 'Bob',
        family_name: 'Builder',
        birth_date: '1988-11-02',
        issuing_country: 'US',
      },
    },
  });
  assert.equal(handoff.ok, true);
  assert.equal(handoff.protectedIdpAttributes.nationality, 'US');
});

test('rejects substituted request digest, substituted signer key, wrong genesis, replay, expiry, missing claim, and eligibility-only profile', () => {
  const { bridge, issuerPrivatePem, advanceTime } = setupBridge();

  // Wrong genesis rejected at challenge creation
  const wrongGen = bridge.createChallenge({
    genesisHash: 'wrong-mainnet-genesis',
    idObjectRequestHash: 'req-x',
    intendedSignerPublicKey: 'pk-1',
    relyingPartyOrigin: 'https://demo.local',
  });
  assert.equal(wrongGen.ok, false);
  assert.equal(wrongGen.code, 'GENESIS_MISMATCH');

  // Eligibility-only profile rejected for native issuance
  const ageCh = bridge.createChallenge({
    genesisHash: 'localnet-p10-test-genesis',
    idObjectRequestHash: 'req-age',
    intendedSignerPublicKey: 'pk-1',
    relyingPartyOrigin: 'https://demo.local',
    profile: 'eudi-age-only',
  });
  const ageRes = bridge.verifyAndIssueHandoff({ challengeId: ageCh.challenge.challengeId });
  assert.equal(ageRes.ok, false);
  assert.equal(ageRes.code, 'ELIGIBILITY_ONLY_PROFILE_DENIED');

  // Missing required claim (no nationality)
  const missCh = bridge.createChallenge({
    genesisHash: 'localnet-p10-test-genesis',
    idObjectRequestHash: 'req-miss',
    intendedSignerPublicKey: 'pk-1',
    relyingPartyOrigin: 'https://demo.local',
  });
  const missingClaimSdJwt = issueSyntheticSdJwtPresentation({
    issuerPrivateKeyPem: issuerPrivatePem,
    claims: { given_name: 'Alice', family_name: 'Example', birthdate: '1992-04-15' },
    nonce: missCh.challenge.nonce,
    audience: 'https://demo.local',
    nowSec: 1_780_000_000,
  });
  const missRes = bridge.verifyAndIssueHandoff({
    challengeId: missCh.challenge.challengeId,
    sdJwt: missingClaimSdJwt,
  });
  assert.equal(missRes.ok, false);
  assert.equal(missRes.code, 'MISSING_REQUIRED_CLAIM');

  // Signer substitution at verify
  const subCh = bridge.createChallenge({
    genesisHash: 'localnet-p10-test-genesis',
    idObjectRequestHash: 'req-sub',
    intendedSignerPublicKey: 'pk-legit',
    relyingPartyOrigin: 'https://demo.local',
  });
  const validSdJwt = issueSyntheticSdJwtPresentation({
    issuerPrivateKeyPem: issuerPrivatePem,
    claims: { given_name: 'A', family_name: 'B', birthdate: '1990-01-01', nationality: 'DE' },
    nonce: subCh.challenge.nonce,
    audience: 'https://demo.local',
    nowSec: 1_780_000_000,
  });
  const subAttempt = bridge.verifyAndIssueHandoff({
    challengeId: subCh.challenge.challengeId,
    sdJwt: validSdJwt,
    expectedIntendedSignerPublicKey: 'pk-attacker',
  });
  assert.equal(subAttempt.ok, false);
  assert.equal(subAttempt.code, 'SIGNER_SUBSTITUTION_DETECTED');

  // Valid handoff, then replay challenge fails
  const okHandoff = bridge.verifyAndIssueHandoff({
    challengeId: subCh.challenge.challengeId,
    sdJwt: validSdJwt,
    expectedIntendedSignerPublicKey: 'pk-legit',
  });
  assert.equal(okHandoff.ok, true);
  const replayCh = bridge.verifyAndIssueHandoff({
    challengeId: subCh.challenge.challengeId,
    sdJwt: validSdJwt,
  });
  assert.equal(replayCh.ok, false);
  assert.equal(replayCh.code, 'CHALLENGE_REPLAYED');

  // Substituted pre-identity request hash at consume fails
  const badReq = bridge.consumeHandoffAssertion({
    handoffJwt: okHandoff.handoffJwt,
    expectedGenesisHash: 'localnet-p10-test-genesis',
    expectedIdObjectRequestHash: 'req-TAMPERED',
    expectedIntendedSignerPublicKey: 'pk-legit',
    expectedRelyingPartyOrigin: 'https://demo.local',
    expectedProfile: 'eudi-pid-sd-jwt',
  });
  assert.equal(badReq.ok, false);
  assert.equal(badReq.code, 'PRE_IDENTITY_REQUEST_MISMATCH');

  // Substituted signer key at consume fails
  const badSigner = bridge.consumeHandoffAssertion({
    handoffJwt: okHandoff.handoffJwt,
    expectedGenesisHash: 'localnet-p10-test-genesis',
    expectedIdObjectRequestHash: 'req-sub',
    expectedIntendedSignerPublicKey: 'pk-attacker',
    expectedRelyingPartyOrigin: 'https://demo.local',
    expectedProfile: 'eudi-pid-sd-jwt',
  });
  assert.equal(badSigner.ok, false);
  assert.equal(badSigner.code, 'SIGNER_KEY_MISMATCH');

  // Expired handoff assertion fails
  advanceTime(120);
  const expired = bridge.consumeHandoffAssertion({
    handoffJwt: okHandoff.handoffJwt,
    expectedGenesisHash: 'localnet-p10-test-genesis',
    expectedIdObjectRequestHash: 'req-sub',
    expectedIntendedSignerPublicKey: 'pk-legit',
    expectedRelyingPartyOrigin: 'https://demo.local',
    expectedProfile: 'eudi-pid-sd-jwt',
  });
  assert.equal(expired.ok, false);
  assert.equal(expired.code, 'HANDOFF_EXPIRED');
});
