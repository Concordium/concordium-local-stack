// SPDX-License-Identifier: AGPL-3.0-only
// Local Stack External Wallet Evidence Bridge (TEST FIXTURE ONLY — NO PRODUCTION POLICY OR KEY).
// Validates synthetic/test OpenID4VP (EUDI PID SD-JWT VC, Google/Apple mDL) presentations,
// emits single-use Ed25519 handoff JWTs bound to pre-identity request digest + intended signer
// key + genesis hash, and atomically consumes them for local test identity issuance.

import crypto from 'node:crypto';

export const HANDOFF_JWT_TYP = 'ccd-ext-id-handoff+jwt';
export const HANDOFF_PROFILE_VERSION = '1.0.0';

export const SUPPORTED_PROFILES = Object.freeze({
  'eudi-pid-sd-jwt': {
    id: 'eudi-pid-sd-jwt',
    format: 'vc+sd-jwt',
    eligibleForNativeIssuance: true,
    assurance: 'high',
    requiredClaims: ['given_name', 'family_name', 'birthdate', 'nationality'],
    description: 'Synthetic/test EUDI PID SD-JWT VC profile for local identity issuance testing',
  },
  'google-mdl-openid4vp': {
    id: 'google-mdl-openid4vp',
    format: 'mso_mdoc',
    eligibleForNativeIssuance: true,
    assurance: 'high',
    requiredClaims: ['given_name', 'family_name', 'birth_date', 'issuing_country'],
    description: 'Synthetic/test Google Wallet mDL OpenID4VP fixture profile',
  },
  'apple-mdl-openid4vp': {
    id: 'apple-mdl-openid4vp',
    format: 'mso_mdoc',
    eligibleForNativeIssuance: true,
    assurance: 'high',
    requiredClaims: ['given_name', 'family_name', 'birth_date', 'issuing_country'],
    description: 'Synthetic/test Apple Wallet mDL OpenID4VP fixture profile',
  },
  'eudi-age-only': {
    id: 'eudi-age-only',
    format: 'vc+sd-jwt',
    eligibleForNativeIssuance: false,
    assurance: 'substantial',
    requiredClaims: ['age_over_18'],
    description: 'Eligibility-only age proof profile (explicitly rejected for native IDP issuance)',
  },
});

function base64UrlEncode(input) {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input, 'utf8');
  return buf.toString('base64url');
}

function base64UrlDecode(str) {
  return Buffer.from(str, 'base64url').toString('utf8');
}

function sha256Hex(input) {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return '[' + value.map((item) => canonicalJson(item)).join(',') + ']';
  }
  const keys = Object.keys(value).sort();
  return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
}

export function computePreIdentityBindingDigest({
  genesisHash,
  idObjectRequestHash,
  intendedSignerPublicKey,
  profile,
  relyingPartyOrigin,
}) {
  return sha256Hex(
    canonicalJson({
      genesisHash,
      idObjectRequestHash,
      intendedSignerPublicKey,
      profile,
      relyingPartyOrigin,
      version: HANDOFF_PROFILE_VERSION,
    })
  );
}

/**
 * Verify a compact RFC 9901 SD-JWT VC presentation (issuer JWT ~ disclosures ~ optional KB-JWT)
 * against an ephemeral test issuer public key and expected challenge nonce & audience.
 */
export function verifyTestSdJwtPresentation({
  sdJwt,
  trustedIssuerPublicKeyPem,
  expectedNonce,
  expectedAudience,
  nowSec = Math.floor(Date.now() / 1000),
}) {
  if (typeof sdJwt !== 'string' || !sdJwt.includes('~')) {
    return { ok: false, code: 'MALFORMED_SD_JWT', message: 'Expected compact SD-JWT VC (~ delimited)' };
  }
  const parts = sdJwt.split('~');
  const issuerJwt = parts[0];
  const maybeKbJwt = parts[parts.length - 1];
  const disclosureStrings = parts.slice(1, -1).filter(Boolean);

  const jwtSegments = issuerJwt.split('.');
  if (jwtSegments.length !== 3) {
    return { ok: false, code: 'MALFORMED_ISSUER_JWT', message: 'Issuer JWT must have 3 segments' };
  }
  const [hdrB64, payB64, sigB64] = jwtSegments;
  const header = JSON.parse(base64UrlDecode(hdrB64));
  if (header.alg !== 'EdDSA') {
    return { ok: false, code: 'UNSUPPORTED_ALG', message: `Expected EdDSA, got ${header.alg}` };
  }
  const sigValid = crypto.verify(
    null,
    Buffer.from(`${hdrB64}.${payB64}`, 'utf8'),
    crypto.createPublicKey(trustedIssuerPublicKeyPem),
    Buffer.from(sigB64, 'base64url')
  );
  if (!sigValid) {
    return { ok: false, code: 'INVALID_ISSUER_SIGNATURE', message: 'Issuer JWT signature failed' };
  }
  const payload = JSON.parse(base64UrlDecode(payB64));
  if (typeof payload.exp === 'number' && payload.exp <= nowSec) {
    return { ok: false, code: 'CREDENTIAL_EXPIRED', message: 'Issuer credential is expired' };
  }

  const sdDigests = new Set(Array.isArray(payload._sd) ? payload._sd : []);
  const claims = { ...payload };
  delete claims._sd;

  for (const disc of disclosureStrings) {
    const digest = crypto.createHash('sha256').update(disc, 'ascii').digest('base64url');
    if (!sdDigests.has(digest)) {
      return { ok: false, code: 'UNCOMMITTED_DISCLOSURE', message: 'Disclosure hash not committed in _sd' };
    }
    const parsed = JSON.parse(base64UrlDecode(disc));
    if (!Array.isArray(parsed) || parsed.length !== 3) {
      return { ok: false, code: 'MALFORMED_DISCLOSURE', message: 'Disclosure must be [salt, name, value]' };
    }
    const [, claimName, claimValue] = parsed;
    claims[claimName] = claimValue;
  }

  // Verify Key-Binding JWT (holder proof of possession + nonce + audience binding)
  if (!maybeKbJwt || maybeKbJwt.split('.').length !== 3) {
    return { ok: false, code: 'MISSING_KB_JWT', message: 'Holder Key-Binding JWT is required' };
  }
  const [kbHdrB64, kbPayB64, kbSigB64] = maybeKbJwt.split('.');
  const kbPayload = JSON.parse(base64UrlDecode(kbPayB64));
  if (kbPayload.nonce !== expectedNonce) {
    return { ok: false, code: 'KB_NONCE_MISMATCH', message: 'KB-JWT nonce does not match challenge' };
  }
  if (kbPayload.aud !== expectedAudience) {
    return { ok: false, code: 'KB_AUD_MISMATCH', message: 'KB-JWT audience does not match relying party' };
  }
  const cnfJwk = payload.cnf?.jwk;
  if (!cnfJwk) {
    return { ok: false, code: 'MISSING_HOLDER_CNF', message: 'Credential lacks cnf.jwk holder key' };
  }
  const holderKey = crypto.createPublicKey({ key: cnfJwk, format: 'jwk' });
  const kbValid = crypto.verify(
    null,
    Buffer.from(`${kbHdrB64}.${kbPayB64}`, 'utf8'),
    holderKey,
    Buffer.from(kbSigB64, 'base64url')
  );
  if (!kbValid) {
    return { ok: false, code: 'INVALID_KB_SIGNATURE', message: 'Holder KB-JWT signature failed' };
  }

  return { ok: true, claims, holderJwk: cnfJwk };
}

/**
 * Helper for tests & local demos to mint a synthetic RFC 9901 SD-JWT VC + KB-JWT.
 */
export function issueSyntheticSdJwtPresentation({
  issuerPrivateKeyPem,
  issuerId = 'https://test-pid-issuer.local',
  holderKeyPair = crypto.generateKeyPairSync('ed25519'),
  claims,
  nonce,
  audience,
  ttlSeconds = 300,
  nowSec = Math.floor(Date.now() / 1000),
}) {
  const holderPublicJwk = holderKeyPair.publicKey.export({ format: 'jwk' });
  const disclosures = [];
  const sdHashes = [];
  for (const [k, v] of Object.entries(claims)) {
    const salt = crypto.randomBytes(12).toString('base64url');
    const encoded = base64UrlEncode(JSON.stringify([salt, k, v]));
    disclosures.push(encoded);
    sdHashes.push(crypto.createHash('sha256').update(encoded, 'ascii').digest('base64url'));
  }

  const hdr = base64UrlEncode(JSON.stringify({ alg: 'EdDSA', typ: 'vc+sd-jwt' }));
  const pay = base64UrlEncode(
    JSON.stringify({
      iss: issuerId,
      iat: nowSec,
      exp: nowSec + ttlSeconds,
      vct: 'urn:eu.europa.ec.eudi:pid:1',
      _sd_alg: 'sha-256',
      _sd: sdHashes,
      cnf: { jwk: holderPublicJwk },
    })
  );
  const sig = crypto
    .sign(null, Buffer.from(`${hdr}.${pay}`, 'utf8'), crypto.createPrivateKey(issuerPrivateKeyPem))
    .toString('base64url');
  const issuerJwt = `${hdr}.${pay}.${sig}`;
  const sdPrefix = `${issuerJwt}~${disclosures.join('~')}~`;
  const sdHash = crypto.createHash('sha256').update(sdPrefix, 'ascii').digest('base64url');

  const kbHdr = base64UrlEncode(JSON.stringify({ alg: 'EdDSA', typ: 'kb+jwt' }));
  const kbPay = base64UrlEncode(
    JSON.stringify({
      iat: nowSec,
      aud: audience,
      nonce,
      sd_hash: sdHash,
    })
  );
  const kbSig = crypto
    .sign(null, Buffer.from(`${kbHdr}.${kbPay}`, 'utf8'), holderKeyPair.privateKey)
    .toString('base64url');

  return `${sdPrefix}${kbHdr}.${kbPay}.${kbSig}`;
}

export class ExternalWalletEvidenceBridge {
  constructor(options = {}) {
    const keyPair = options.handoffKeyPair ?? crypto.generateKeyPairSync('ed25519');
    this.handoffPrivateKey = keyPair.privateKey;
    this.handoffPublicKey = keyPair.publicKey;
    this.handoffKid = options.handoffKid ?? 'local-stack-ext-wallet-bridge-v1';
    this.issuerId = options.issuerId ?? 'http://external-wallet-verifier:7022';
    this.idpAudience = options.idpAudience ?? 'http://identity-provider-service:7011';
    this.expectedGenesisHash = options.expectedGenesisHash ?? 'localnet-p10-test-genesis';
    this.challengeTtlSec = options.challengeTtlSec ?? 300;
    this.handoffTtlSec = options.handoffTtlSec ?? 60;
    this.now = options.now ?? (() => Math.floor(Date.now() / 1000));
    this.trustedSdJwtIssuers = new Map(Object.entries(options.trustedSdJwtIssuers ?? {}));
    this.challenges = new Map();
    this.consumedJtis = new Map();
  }

  getJwks() {
    const jwk = this.handoffPublicKey.export({ format: 'jwk' });
    return {
      keys: [
        {
          ...jwk,
          kid: this.handoffKid,
          use: 'sig',
          alg: 'EdDSA',
        },
      ],
    };
  }

  createChallenge({
    genesisHash,
    idObjectRequestHash,
    intendedSignerPublicKey,
    relyingPartyOrigin,
    profile = 'eudi-pid-sd-jwt',
  }) {
    const profileDef = SUPPORTED_PROFILES[profile];
    if (!profileDef) {
      return { ok: false, code: 'UNSUPPORTED_PROFILE', message: `Unknown profile: ${profile}` };
    }
    if (genesisHash !== this.expectedGenesisHash) {
      return {
        ok: false,
        code: 'GENESIS_MISMATCH',
        message: `Expected genesis ${this.expectedGenesisHash}, got ${genesisHash}`,
      };
    }
    if (!idObjectRequestHash || !intendedSignerPublicKey || !relyingPartyOrigin) {
      return {
        ok: false,
        code: 'MISSING_BINDING_FIELDS',
        message: 'idObjectRequestHash, intendedSignerPublicKey, and relyingPartyOrigin are required',
      };
    }

    const challengeId = crypto.randomUUID();
    const nonce = crypto.randomBytes(24).toString('base64url');
    const nowSec = this.now();
    const preIdentityRequestDigest = computePreIdentityBindingDigest({
      genesisHash,
      idObjectRequestHash,
      intendedSignerPublicKey,
      profile,
      relyingPartyOrigin,
    });

    const record = {
      challengeId,
      nonce,
      genesisHash,
      idObjectRequestHash,
      intendedSignerPublicKey,
      relyingPartyOrigin,
      profile,
      preIdentityRequestDigest,
      issuedAt: nowSec,
      expiresAt: nowSec + this.challengeTtlSec,
      used: false,
    };
    this.challenges.set(challengeId, record);

    return { ok: true, challenge: record };
  }

  verifyAndIssueHandoff({
    challengeId,
    sdJwt,
    syntheticMdlEvidence,
    trustedIssuerId = 'https://test-pid-issuer.local',
    expectedIntendedSignerPublicKey,
  }) {
    const ch = this.challenges.get(challengeId);
    if (!ch) {
      return { ok: false, code: 'UNKNOWN_CHALLENGE', message: 'Challenge not found' };
    }
    if (ch.used) {
      return { ok: false, code: 'CHALLENGE_REPLAYED', message: 'Challenge has already been redeemed' };
    }
    const nowSec = this.now();
    if (ch.expiresAt <= nowSec) {
      return { ok: false, code: 'CHALLENGE_EXPIRED', message: 'Challenge expired' };
    }
    if (
      expectedIntendedSignerPublicKey &&
      expectedIntendedSignerPublicKey !== ch.intendedSignerPublicKey
    ) {
      return {
        ok: false,
        code: 'SIGNER_SUBSTITUTION_DETECTED',
        message: 'Intended signer key does not match enrolled challenge',
      };
    }

    const profileDef = SUPPORTED_PROFILES[ch.profile];
    if (!profileDef.eligibleForNativeIssuance) {
      return {
        ok: false,
        code: 'ELIGIBILITY_ONLY_PROFILE_DENIED',
        message: `Profile ${ch.profile} is eligibility-only and cannot authorize native identity issuance`,
      };
    }

    let verifiedClaims;
    if (profileDef.format === 'vc+sd-jwt') {
      const issuerPem = this.trustedSdJwtIssuers.get(trustedIssuerId);
      if (!issuerPem) {
        return { ok: false, code: 'UNTRUSTED_ISSUER', message: `Issuer not in test trust list: ${trustedIssuerId}` };
      }
      const res = verifyTestSdJwtPresentation({
        sdJwt,
        trustedIssuerPublicKeyPem: issuerPem,
        expectedNonce: ch.nonce,
        expectedAudience: ch.relyingPartyOrigin,
        nowSec,
      });
      if (!res.ok) return res;
      verifiedClaims = res.claims;
    } else if (profileDef.format === 'mso_mdoc') {
      if (!syntheticMdlEvidence || typeof syntheticMdlEvidence !== 'object') {
        return { ok: false, code: 'MISSING_MDL_EVIDENCE', message: 'syntheticMdlEvidence is required for mDL profile' };
      }
      if (syntheticMdlEvidence.nonce !== ch.nonce) {
        return { ok: false, code: 'MDL_NONCE_MISMATCH', message: 'mDL fixture nonce mismatch' };
      }
      if (syntheticMdlEvidence.audience !== ch.relyingPartyOrigin) {
        return { ok: false, code: 'MDL_AUD_MISMATCH', message: 'mDL fixture audience mismatch' };
      }
      verifiedClaims = syntheticMdlEvidence.claims ?? {};
    }

    for (const required of profileDef.requiredClaims) {
      if (
        verifiedClaims[required] === undefined ||
        verifiedClaims[required] === null ||
        verifiedClaims[required] === ''
      ) {
        return {
          ok: false,
          code: 'MISSING_REQUIRED_CLAIM',
          message: `Missing required claim '${required}' for profile ${ch.profile}`,
        };
      }
    }

    ch.used = true;

    const jti = crypto.randomUUID();
    const payload = {
      ver: HANDOFF_PROFILE_VERSION,
      iss: this.issuerId,
      aud: this.idpAudience,
      jti,
      iat: nowSec,
      exp: nowSec + this.handoffTtlSec,
      enrollmentChallengeId: ch.challengeId,
      genesisHash: ch.genesisHash,
      intendedSignerPublicKey: ch.intendedSignerPublicKey,
      preIdentityRequestDigest: ch.preIdentityRequestDigest,
      relyingPartyOrigin: ch.relyingPartyOrigin,
      profile: ch.profile,
      assurance: profileDef.assurance,
      outcome: 'approved',
      // Redacted non-PII summary in JWT; actual protected attributes pass only over authenticated IDP channel
      verifiedAttributeCount: profileDef.requiredClaims.length,
    };

    const hdr = base64UrlEncode(JSON.stringify({ alg: 'EdDSA', typ: HANDOFF_JWT_TYP, kid: this.handoffKid }));
    const pay = base64UrlEncode(JSON.stringify(payload));
    const sig = crypto
      .sign(null, Buffer.from(`${hdr}.${pay}`, 'utf8'), this.handoffPrivateKey)
      .toString('base64url');

    return {
      ok: true,
      handoffJwt: `${hdr}.${pay}.${sig}`,
      payload,
      protectedIdpAttributes: mapToConcordiumTestAttributes(verifiedClaims, ch.profile),
    };
  }

  /**
   * Atomically verifies and consumes a signed handoff JWT on the IDP side.
   * Identical retries with the exact same binding return the original decision idempotently;
   * altered bindings or substituted requests/keys/networks are rejected.
   */
  consumeHandoffAssertion({
    handoffJwt,
    expectedGenesisHash = this.expectedGenesisHash,
    expectedIdObjectRequestHash,
    expectedIntendedSignerPublicKey,
    expectedRelyingPartyOrigin,
    expectedProfile,
  }) {
    if (typeof handoffJwt !== 'string' || handoffJwt.split('.').length !== 3) {
      return { ok: false, code: 'MALFORMED_HANDOFF_JWT', message: 'Invalid compact JWT format' };
    }
    const [hdrB64, payB64, sigB64] = handoffJwt.split('.');
    const header = JSON.parse(base64UrlDecode(hdrB64));
    if (header.alg !== 'EdDSA' || header.typ !== HANDOFF_JWT_TYP) {
      return { ok: false, code: 'INVALID_HANDOFF_HEADER', message: 'Unexpected JWT header alg/typ' };
    }
    const sigValid = crypto.verify(
      null,
      Buffer.from(`${hdrB64}.${payB64}`, 'utf8'),
      this.handoffPublicKey,
      Buffer.from(sigB64, 'base64url')
    );
    if (!sigValid) {
      return { ok: false, code: 'INVALID_HANDOFF_SIGNATURE', message: 'Handoff JWT signature failed' };
    }

    const payload = JSON.parse(base64UrlDecode(payB64));
    const nowSec = this.now();
    if (payload.iss !== this.issuerId || payload.aud !== this.idpAudience) {
      return { ok: false, code: 'UNTRUSTED_HANDOFF_ISS_AUD', message: 'Issuer or audience mismatch' };
    }
    if (payload.exp <= nowSec) {
      return { ok: false, code: 'HANDOFF_EXPIRED', message: 'Handoff assertion has expired' };
    }
    if (payload.genesisHash !== expectedGenesisHash) {
      return { ok: false, code: 'NETWORK_MISMATCH', message: 'Handoff genesis hash does not match node' };
    }
    if (payload.intendedSignerPublicKey !== expectedIntendedSignerPublicKey) {
      return { ok: false, code: 'SIGNER_KEY_MISMATCH', message: 'Intended signer public key mismatch' };
    }

    const recomputedDigest = computePreIdentityBindingDigest({
      genesisHash: expectedGenesisHash,
      idObjectRequestHash: expectedIdObjectRequestHash,
      intendedSignerPublicKey: expectedIntendedSignerPublicKey,
      profile: expectedProfile ?? payload.profile,
      relyingPartyOrigin: expectedRelyingPartyOrigin ?? payload.relyingPartyOrigin,
    });
    if (recomputedDigest !== payload.preIdentityRequestDigest) {
      return {
        ok: false,
        code: 'PRE_IDENTITY_REQUEST_MISMATCH',
        message: 'Pre-identity request digest does not match signed handoff',
      };
    }

    const existing = this.consumedJtis.get(payload.jti);
    if (existing) {
      if (existing.bindingDigest === recomputedDigest) {
        return { ok: true, idempotentRetry: true, issuanceDecision: existing.decision };
      }
      return {
        ok: false,
        code: 'HANDOFF_REPLAY_CONFLICT',
        message: 'Handoff assertion jti was already consumed under a different request binding',
      };
    }

    const decision = {
      decisionId: crypto.randomUUID(),
      jti: payload.jti,
      status: 'approved_for_test_idp_issuance',
      genesisHash: payload.genesisHash,
      intendedSignerPublicKey: payload.intendedSignerPublicKey,
      profile: payload.profile,
      assurance: payload.assurance,
      consumedAt: nowSec,
      note: 'TEST FIXTURE DECISION ONLY — not a production DTS approval',
    };
    this.consumedJtis.set(payload.jti, { bindingDigest: recomputedDigest, decision });

    return { ok: true, idempotentRetry: false, issuanceDecision: decision };
  }
}

function mapToConcordiumTestAttributes(claims, profile) {
  const dobRaw = String(claims.birthdate ?? claims.birth_date ?? '1990-01-01').replace(/-/g, '');
  return {
    firstName: String(claims.given_name ?? 'Test'),
    lastName: String(claims.family_name ?? 'User'),
    dob: dobRaw,
    countryOfResidence: String(claims.country_of_residence ?? claims.issuing_country ?? claims.nationality ?? 'DK'),
    nationality: String(claims.nationality ?? claims.issuing_country ?? 'DK'),
    idDocType: profile === 'eudi-pid-sd-jwt' ? '1' : '3',
    idDocIssuer: String(claims.issuing_country ?? claims.nationality ?? 'DK'),
    idDocIssuedAt: '20250101',
    idDocExpiresAt: '20350101',
  };
}
