'use strict';
// Bosch registration contract from the official Postman collection.

const https = require('https');
const selfsigned = require('selfsigned');

const PAIR_PORT = 8443;
const CLIENT_ID_PREFIX = 'oss_';

function assertOssClientId(clientId) {
  if (!clientId || !clientId.startsWith(CLIENT_ID_PREFIX)) {
    throw new Error(`clientId must start with '${CLIENT_ID_PREFIX}' (Bosch ToS)`);
  }
  if (!/^[a-zA-Z0-9_-]{4,64}$/.test(clientId)) {
    throw new Error('clientId must be 4-64 chars of [A-Za-z0-9_-]');
  }
}

/** Generate a self-signed client certificate valid for 10 years. */
async function generateClientCert(clientId) {
  assertOssClientId(clientId);
  const attrs = [{ name: 'commonName', value: clientId }];
  const pems = await selfsigned.generate(attrs, {
    keySize: 2048,
    days: 3650,
    algorithm: 'sha256',
  });
  return { cert: pems.cert, key: pems.private, clientId };
}

function formatCertificate(cert) {
  return String(cert).replace(/\r\n/g, '\n').replace(/\n+$/, '').replace(/\n/g, '\r');
}

function postPair({ host, port = PAIR_PORT, systemPassword, clientId, name, certificate, timeoutMs = 65000, ca }) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({
      '@type': 'client',
      id: clientId,
      name,
      primaryRole: 'ROLE_RESTRICTED_CLIENT',
      certificate: formatCertificate(certificate),
    });
    const req = https.request({
      host,
      port,
      method: 'POST',
      path: '/smarthome/clients',
      rejectUnauthorized: false,
      ca,
      timeout: timeoutMs,
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        Systempassword: Buffer.from(String(systemPassword), 'utf8').toString('base64'),
      },
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        let parsed = null;
        try { parsed = data ? JSON.parse(data) : null; } catch { parsed = data; }
        resolve({ statusCode: res.statusCode, body: parsed });
      });
    });
    req.on('timeout', () => {
      const err = new Error('pairing request timed out');
      err.code = 'ETIMEDOUT';
      req.destroy(err);
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

function registrationError(statusCode) {
  if (statusCode === 400) return new Error('Bosch hat die Registrierung abgelehnt (HTTP 400): Zertifikat oder Parameter sind ungueltig.');
  if (statusCode === 401) return new Error('Bosch hat die Registrierung abgelehnt (HTTP 401): Systempasswort falsch.');
  return new Error(`Bosch hat die Registrierung abgelehnt (HTTP ${statusCode}). Die Ursache ist fuer diesen Status nicht dokumentiert.`);
}

function transportError(err) {
  if (err.code === 'ETIMEDOUT') return new Error('Zeitueberschreitung bei der Registrierung. Pruefen Sie die Freigabe am Controller und die Erreichbarkeit von Port 8443.');
  if (err.code === 'ENOTFOUND' || err.code === 'EAI_AGAIN') return new Error('Bosch-Controller nicht erreichbar: IP-Adresse konnte nicht aufgeloest werden.');
  if (err.code === 'ECONNREFUSED') return new Error('Bosch-Controller nicht erreichbar: Port 8443 verweigert die Verbindung.');
  if (err.code === 'ENETUNREACH' || err.code === 'EHOSTUNREACH') return new Error('Bosch-Controller nicht erreichbar: Netzwerkpfad fehlt.');
  if (/CERT_|TLS|SSL|certificate/i.test(`${err.code || ''} ${err.message || ''}`)) return new Error('TLS-Verbindungsfehler zum Bosch-Controller.');
  return new Error('Registrierung fehlgeschlagen: Bosch-Controller oder Netzwerk nicht erreichbar.');
}

/**
 * Full registration round. Bosch's documented button timing is model-specific.
 * Returns material to persist for the ShcClient.
 */
async function pair({ host, systemPassword, clientId, name, port = PAIR_PORT, ca, timeoutMs }) {
  const cid = clientId || `${CLIENT_ID_PREFIX}hcu-bosch-bridge`;
  assertOssClientId(cid);
  if (typeof systemPassword !== 'string' || systemPassword.length === 0) {
    throw new Error('Bosch-Systempasswort erforderlich.');
  }
  const { cert, key } = await generateClientCert(cid);
  const clientName = name || 'oss_HCU Bosch Bridge';
  const qualifiedName = clientName.startsWith(CLIENT_ID_PREFIX) ? clientName : `${CLIENT_ID_PREFIX}${clientName}`;
  let res;
  try {
    res = await postPair({ host, port, systemPassword, clientId: cid, name: qualifiedName, certificate: cert, ca, timeoutMs });
  } catch (err) {
    throw transportError(err);
  }
  if (res.statusCode !== 200 && res.statusCode !== 201) {
    throw registrationError(res.statusCode);
  }
  return { clientId: cid, name: qualifiedName, cert, key, response: res.body };
}

module.exports = { pair, generateClientCert, assertOssClientId, formatCertificate, PAIR_PORT, CLIENT_ID_PREFIX };
