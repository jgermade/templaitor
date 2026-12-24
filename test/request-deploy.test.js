// scripts/request-deploy.sh against a stand-in for GitHub's OIDC endpoint and deploymatic
import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'

const SCRIPT = path.resolve(import.meta.dirname, '../scripts/request-deploy.sh')
const has = cmd => spawnSync('sh', ['-c', `command -v ${cmd}`]).status === 0
const skip = process.platform === 'win32' || !['bash', 'curl', 'jq'].every(has) ? 'needs bash, curl and jq' : false

async function deploy({ statuses = [], refuse = false }) {
  const seen = { tokens: 0, bearers: [], body: null }
  let base = ''
  const server = http.createServer((req, res) => {
    const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)) }
    const url = new URL(req.url, base)
    if (url.pathname === '/oidc') {
      assert.equal(url.searchParams.get('audience'), base)
      assert.equal(req.headers.authorization, 'bearer request-token')
      return send(200, { value: `jwt-${++seen.tokens}` })
    }
    seen.bearers.push(req.headers.authorization)
    if (req.method === 'POST' && url.pathname === '/v1/deploys') {
      let text = ''
      req.on('data', d => { text += d }).on('end', () => {
        seen.body = JSON.parse(text)
        if (refuse) send(403, { error: 'forbidden' })
        else send(202, { id: 7, status: 'queued', url: '/v1/deploys/7' })
      })
      return
    }
    assert.equal(url.pathname, '/v1/deploys/7')
    const status = statuses.length > 1 ? statuses.shift() : statuses[0]
    if (status === 'down') return send(502, {})
    send(200, { id: 7, status, error: status === 'failed' ? 'rollout timed out' : null })
  })
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  base = `http://127.0.0.1:${server.address().port}`
  const env = {
    ...process.env, no_proxy: '127.0.0.1', NO_PROXY: '127.0.0.1', DEPLOYMATIC_URL: `${base}/`, DEPLOYMATIC_INTERVAL: '0.05', DEPLOYMATIC_TIMEOUT: '3',
    ACTIONS_ID_TOKEN_REQUEST_URL: `${base}/oidc?api-version=2.0`, ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'request-token',
  }
  const child = spawn('bash', [SCRIPT, '1.2.3'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = ''
  child.stdout.on('data', d => { out += d })
  child.stderr.on('data', d => { out += d })
  const code = await new Promise(r => child.on('close', r))
  server.close()
  server.closeAllConnections()
  return { code, out, ...seen }
}

test('request-deploy.sh: asks for the deploy with a token for each request and waits for the result', { skip }, async () => {
  const r = await deploy({ statuses: ['verifying', 'down', 'deploying', 'succeeded'] })
  assert.equal(r.code, 0, r.out)
  assert.deepEqual(r.body, { project: 'templaitor', environment: 'production', version: '1.2.3' })
  assert.deepEqual(r.bearers, r.bearers.map((_, i) => `Bearer jwt-${i + 1}`))
})

test('request-deploy.sh: fails when the deploy is refused, fails or takes too long', { skip }, async () => {
  const [refused, failed, slow] = await Promise.all([deploy({ refuse: true }), deploy({ statuses: ['failed'] }), deploy({ statuses: ['deploying'] })])
  assert.equal(refused.code, 1)
  assert.match(refused.out, /refused the deploy: .*forbidden/)
  assert.equal(failed.code, 1)
  assert.match(failed.out, /rollout timed out/)
  assert.equal(slow.code, 1)
  assert.match(slow.out, /still deploying/)
})
