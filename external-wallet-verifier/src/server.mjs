// SPDX-License-Identifier: AGPL-3.0-only
// HTTP server exposing the opt-in Local Stack External Wallet Evidence Bridge (TEST ONLY).

import http from 'node:http';
import crypto from 'node:crypto';
import {
  ExternalWalletEvidenceBridge,
  SUPPORTED_PROFILES,
  issueSyntheticSdJwtPresentation,
} from './handoff.mjs';

const PORT = Number(process.env.PORT ?? 7022);
const GENESIS_HASH = process.env.LOCAL_GENESIS_HASH ?? 'localnet-p10-test-genesis';
const IDP_URL = process.env.IDENTITY_PROVIDER_URL ?? 'http://identity-provider-service:7011';

// Ephemeral synthetic test PID issuer keypair generated on boot (never persisted, test only).
const testPidIssuerKeys = crypto.generateKeyPairSync('ed25519');
const testPidIssuerPublicPem = testPidIssuerKeys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
const testPidIssuerPrivatePem = testPidIssuerKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

const bridge = new ExternalWalletEvidenceBridge({
  expectedGenesisHash: GENESIS_HASH,
  idpAudience: IDP_URL,
  trustedSdJwtIssuers: {
    'https://test-pid-issuer.local': testPidIssuerPublicPem,
  },
});

function sendJson(res, statusCode, body) {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(payload);
}

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) {
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? JSON.parse(raw) : {};
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);

    if (req.method === 'GET' && url.pathname === '/health') {
      return sendJson(res, 200, {
        status: 'ok',
        mode: 'local-stack-test-fixture',
        genesisHash: GENESIS_HASH,
        idpAudience: IDP_URL,
      });
    }

    if (req.method === 'GET' && url.pathname === '/.well-known/jwks.json') {
      return sendJson(res, 200, bridge.getJwks());
    }

    if (req.method === 'GET' && url.pathname === '/api/v1/profiles') {
      return sendJson(res, 200, { profiles: Object.values(SUPPORTED_PROFILES) });
    }

    if (req.method === 'POST' && url.pathname === '/api/v1/challenges') {
      const body = await readJsonBody(req);
      const out = bridge.createChallenge(body);
      return sendJson(res, out.ok ? 201 : 400, out);
    }

    if (req.method === 'POST' && url.pathname === '/api/v1/test-fixture/mint-sd-jwt') {
      // Convenience test-only endpoint to mint a synthetic EUDI PID SD-JWT VC for a challenge.
      const body = await readJsonBody(req);
      const sdJwt = issueSyntheticSdJwtPresentation({
        issuerPrivateKeyPem: testPidIssuerPrivatePem,
        claims: body.claims ?? {
          given_name: 'Alice',
          family_name: 'Example',
          birthdate: '1992-04-15',
          nationality: 'DK',
          country_of_residence: 'DK',
        },
        nonce: body.nonce,
        audience: body.audience,
      });
      return sendJson(res, 200, { ok: true, sdJwt, note: 'TEST FIXTURE ONLY' });
    }

    if (req.method === 'POST' && url.pathname === '/api/v1/verify-and-handoff') {
      const body = await readJsonBody(req);
      const out = bridge.verifyAndIssueHandoff(body);
      return sendJson(res, out.ok ? 200 : 400, out);
    }

    if (req.method === 'POST' && url.pathname === '/api/v1/idp-handoff/consume') {
      const body = await readJsonBody(req);
      const out = bridge.consumeHandoffAssertion(body);
      return sendJson(res, out.ok ? 200 : 400, out);
    }

    return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', message: 'Route not found' });
  } catch (err) {
    return sendJson(res, 500, {
      ok: false,
      code: 'INTERNAL_ERROR',
      message: err instanceof Error ? err.message : String(err),
    });
  }
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(
    `[external-wallet-verifier] TEST FIXTURE listening on :${PORT} (genesis=${GENESIS_HASH}, idp=${IDP_URL})`
  );
});
