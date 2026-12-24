import test from 'node:test'
import assert from 'node:assert/strict'
import { deviceOf, passkeyProvider } from '../src/service/passkeys.js'

test('passkeys: provider from the AAGUID', () => {
  assert.equal(passkeyProvider('ea9b8d66-4d01-1d21-3ce4-b6b48cb575d4'), 'Google Password Manager')
  assert.equal(passkeyProvider('FBFC3007-154E-4ECC-8C0B-6E020557D7BD'), 'iCloud Keychain')
  assert.equal(passkeyProvider('cb69481e-8ff7-4039-93ec-0a2729a154a8'), 'YubiKey')
  for (const unknown of ['00000000-0000-0000-0000-000000000000', 'constructor', '', null, undefined]) assert.equal(passkeyProvider(unknown), null)
})

test('passkeys: browser and system from the User-Agent', () => {
  const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko)'
  for (const [ua, browser, os] of [
    [`${mac} Chrome/143.0.0.0 Safari/537.36`, 'Chrome', 'Mac'],
    [`${mac} Version/26.0 Safari/605.1.15`, 'Safari', 'Mac'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0', 'Edge', 'Windows'],
    ['Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0', 'Firefox', 'Linux'],
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.0.0 Mobile/15E148 Safari/604.1', 'Chrome', 'iPhone'],
    ['Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/28.0 Chrome/130.0.0.0 Mobile Safari/537.36', 'Samsung Internet', 'Android'],
    ['curl/8.5.0', null, null],
    [undefined, null, null],
  ]) assert.deepEqual(deviceOf(ua), { browser, os }, ua)
})
