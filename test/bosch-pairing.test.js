'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const https = require('https');
const net = require('net');
const os = require('os');
const path = require('path');
const EventEmitter = require('events');

const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bosch-pairing-test-'));
process.env.DATA_DIR = dataDir;

const BoschManager = require('../server/bosch');
const pairing = require('../server/bosch/pairing');
const WebUiServer = require('../server/webui/server');
const applog = require('../server/applog');
const ShcClient = require('../server/bosch/shc-client');
const { createMockShc } = require('../scripts/mock-shc');

const SYSTEM_PASSWORD = 'system-password-test-only';
let mock;
let ports;

async function unusedPort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject));
  const { port } = server.address();
  await new Promise((resolve, reject) => server.close((err) => err ? reject(err) : resolve()));
  return port;
}

function fakeStore() {
  const values = { boschHost: '', boschPaired: false, enableScenarios: true, webuiPin: 'private-webui-pin' };
  return {
    get: (key) => values[key],
    getAll: () => Object.assign({}, values),
    setMany: (patch) => Object.assign(values, patch),
  };
}

function rawRegistration(body) {
  const payload = JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const request = https.request({
      host: '127.0.0.1',
      port: ports.pairPort,
      method: 'POST',
      path: '/smarthome/clients',
      rejectUnauthorized: false,
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
        Systempassword: Buffer.from(SYSTEM_PASSWORD).toString('base64'),
      },
    }, (response) => {
      response.resume();
      response.on('end', () => resolve(response.statusCode));
    });
    request.on('error', reject);
    request.end(payload);
  });
}

test.before(async () => {
  ports = { pairPort: await unusedPort(), apiPort: await unusedPort(), infoPort: await unusedPort() };
  mock = createMockShc(Object.assign({}, ports, { systemPassword: SYSTEM_PASSWORD }));
  await mock.start();
});

test.beforeEach(async () => {
  await fs.promises.rm(path.join(dataDir, 'bosch'), { recursive: true, force: true });
  mock.opts.physicalApproval = true;
  mock.opts.responseDelayMs = 0;
  mock.opts.registrationStatus = 0;
  mock.apiRequests = [];
  mock.lastRegistration = null;
});

test.after(async () => {
  await mock.stop();
  await fs.promises.rm(dataDir, { recursive: true, force: true });
});

test('uses Bosch default registration, API, and public-information ports', () => {
  const client = new ShcClient({ host: '127.0.0.1' });
  assert.equal(pairing.PAIR_PORT, 8443);
  assert.equal(client.apiPort, 8444);
  assert.equal(client.infoPort, 8446);
});

test('registers RSA-2048 client using Bosch schema, port 8443 and connects on API port 8444', async () => {
  const store = fakeStore();
  const manager = new BoschManager({ store, ports });
  const status = await manager.pair('127.0.0.1', SYSTEM_PASSWORD);

  assert.equal(status.connected, true);
  assert.equal(mock.lastRegistration.port, ports.pairPort);
  assert.equal(mock.lastRegistration.path, '/smarthome/clients');
  assert.equal(mock.lastRegistration.systemPasswordAccepted, true);
  assert.deepEqual(mock.lastRegistration.fields, ['@type', 'certificate', 'id', 'name', 'primaryRole']);
  assert.equal(mock.lastRegistration.clientId, 'oss_hcu-bosch-bridge');
  assert.equal(mock.lastRegistration.primaryRole, 'ROLE_RESTRICTED_CLIENT');
  assert.equal(mock.lastRegistration.modulusLength, 2048);
  assert.equal(mock.lastRegistration.certificateUsesCrOnly, true);
  assert.ok(mock.apiRequests.some((request) => request.url === '/smarthome/devices' && request.apiVersion === '3.12'));
  assert.ok(fs.existsSync(path.join(dataDir, 'bosch', 'client.crt')));
  assert.ok(fs.existsSync(path.join(dataDir, 'bosch', 'client.key')));
  assert.ok(fs.existsSync(path.join(dataDir, 'bosch', 'meta.json')));

  await manager.disconnect();
  const restartedManager = new BoschManager({ store, ports });
  await restartedManager.start();
  assert.equal(restartedManager.status().connected, true);
  await restartedManager.disconnect();
});

test('rejects a wrong system password as the documented HTTP 401 cause', async () => {
  await assert.rejects(
    pairing.pair({ host: '127.0.0.1', port: ports.pairPort, systemPassword: 'wrong-password' }),
    /HTTP 401.*Systempasswort falsch/,
  );
});

test('reports physical-registration denial without inventing an HTTP 403 meaning', async () => {
  mock.opts.physicalApproval = false;
  await assert.rejects(
    pairing.pair({ host: '127.0.0.1', port: ports.pairPort, systemPassword: SYSTEM_PASSWORD }),
    /HTTP 403.*Ursache ist fuer diesen Status nicht dokumentiert/,
  );
});

test('maps documented HTTP 400 to invalid certificate or parameters', async () => {
  mock.opts.registrationStatus = 400;
  await assert.rejects(
    pairing.pair({ host: '127.0.0.1', port: ports.pairPort, systemPassword: SYSTEM_PASSWORD }),
    /HTTP 400.*Zertifikat oder Parameter/,
  );
});

test('mock rejects an invalid certificate with HTTP 400', async () => {
  const statusCode = await rawRegistration({
    '@type': 'client', id: 'oss_invalid', name: 'oss_invalid',
    primaryRole: 'ROLE_RESTRICTED_CLIENT', certificate: 'not a certificate',
  });
  assert.equal(statusCode, 400);
});

test('times out when the controller does not answer during registration', async () => {
  mock.opts.responseDelayMs = 200;
  await assert.rejects(
    pairing.pair({ host: '127.0.0.1', port: ports.pairPort, systemPassword: SYSTEM_PASSWORD, timeoutMs: 30 }),
    /Zeitueberschreitung/,
  );
});

test('distinguishes an unreachable registration port', async () => {
  await assert.rejects(
    pairing.pair({ host: '127.0.0.1', port: await unusedPort(), systemPassword: SYSTEM_PASSWORD }),
    /Port 8443 verweigert/,
  );
});

test('keeps secrets out of status, settings response, and logs', async () => {
  const store = fakeStore();
  const manager = new BoschManager({ store, ports });
  const status = await manager.pair('127.0.0.1', SYSTEM_PASSWORD);
  assert.equal(JSON.stringify(status).includes(SYSTEM_PASSWORD), false);

  const hcu = new EventEmitter();
  hcu.host = 'hcu.local';
  hcu.connected = false;
  hcu.readiness = 'READY';
  const webui = new WebUiServer({
    pluginId: 'test', pkgVersion: 'test', hcu, store, registry: null,
    bosch: manager, boschStatus: () => manager.status(),
  });
  const webPort = await unusedPort();
  await webui.start(webPort, '127.0.0.1');
  try {
    const response = await fetch(`http://127.0.0.1:${webPort}/api/settings`);
    const body = await response.json();
    assert.equal(Object.hasOwn(body.settings, 'webuiPin'), false);
    assert.equal(JSON.stringify(body).includes(SYSTEM_PASSWORD), false);
    assert.equal(JSON.stringify(manager.status()).includes('BEGIN PRIVATE KEY'), false);
    assert.equal(applog.since(0).some((entry) => entry.text.includes(SYSTEM_PASSWORD)), false);
  } finally {
    webui.stop();
    if (webui.server.closeAllConnections) webui.server.closeAllConnections();
    await manager.disconnect();
  }
});

test('unpair removes local credentials but does not claim an undocumented remote delete', async () => {
  const store = fakeStore();
  const manager = new BoschManager({ store, ports });
  await manager.pair('127.0.0.1', SYSTEM_PASSWORD);
  const registeredClients = mock.pairedClients.size;
  await manager.unpair();

  assert.equal(store.get('boschPaired'), false);
  assert.equal(mock.pairedClients.size, registeredClients);
  assert.equal(fs.existsSync(path.join(dataDir, 'bosch', 'client.key')), false);
  assert.equal(store.get('enableScenarios'), true);
});