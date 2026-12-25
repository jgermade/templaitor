// site/setup.sh (the one-line installer): install, update, reinstall and uninstall of the binary bundle
// against a local release mirror (file://), with checksum verification.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { execFileSync, spawnSync } from 'node:child_process'

const SETUP = path.resolve(import.meta.dirname, '../site/setup.sh')
const TARGET = `${{ linux: 'linux', darwin: 'darwin' }[process.platform]}-${{ x64: 'x64', arm64: 'arm64' }[process.arch]}`
const has = cmd => spawnSync('sh', ['-c', `command -v ${cmd}`]).status === 0
const skip = !['linux', 'darwin'].includes(process.platform) || !has('curl') || !has('tar') ? 'needs a POSIX shell, curl and tar' : false

// A fake bundle: same layout as scripts/build-binary.mjs, the launcher prints the version
function publish(dir, version) {
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-stage-'))
  fs.mkdirSync(path.join(stage, 'templaitor/bin'), { recursive: true })
  fs.writeFileSync(path.join(stage, 'templaitor/VERSION'), `${version}\n`)
  fs.writeFileSync(path.join(stage, 'templaitor/bin/templaitor'), `#!/bin/sh\necho ${version}\n`, { mode: 0o755 })
  const name = `templaitor-${TARGET}.tar.gz`
  for (const sub of ['latest/download', `download/v${version}`]) {
    const out = path.join(dir, sub)
    fs.mkdirSync(out, { recursive: true })
    execFileSync('tar', ['-czf', path.join(out, name), '-C', stage, 'templaitor'])
    const sha = crypto.createHash('sha256').update(fs.readFileSync(path.join(out, name))).digest('hex')
    fs.writeFileSync(path.join(out, `${name}.sha256`), `${sha}  ${name}\n`)
  }
  fs.rmSync(stage, { recursive: true, force: true })
  return path.join(dir, 'latest/download', `${name}.sha256`)
}

test('setup.sh: install, update, reinstall and uninstall the binary', { skip }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-setup-'))
  const mirror = path.join(tmp, 'mirror')
  const prefix = path.join(tmp, 'prefix')
  const bin = path.join(prefix, 'bin/templaitor')
  const env = { ...process.env, TEMPLAITOR_DOWNLOAD_URL: `file://${mirror}`, NO_COLOR: '1' }
  const setup = (...argv) => spawnSync('sh', [SETUP, ...argv, '--prefix', prefix], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  const version = () => execFileSync(bin, ['--version'], { encoding: 'utf8' }).trim()
  try {
    publish(mirror, '1.0.0')

    let r = setup('install')
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stderr, /Checksum verified/)
    assert.equal(version(), '1.0.0')
    assert.ok(fs.lstatSync(bin).isSymbolicLink())

    r = setup('install')
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stderr, /already installed/)

    r = setup('update')
    assert.match(r.stderr, /up to date/)

    publish(mirror, '1.1.0')
    r = setup('update')
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stderr, /1\.0\.0 → 1\.1\.0/)
    assert.equal(version(), '1.1.0')

    r = setup('reinstall', '--version', '1.0.0')
    assert.equal(r.status, 0, r.stderr)
    assert.equal(version(), '1.0.0')

    const sums = publish(mirror, '1.2.0')
    fs.writeFileSync(sums, `${'0'.repeat(64)}  x\n`)
    r = setup('update')
    assert.equal(r.status, 1)
    assert.match(r.stderr, /Checksum mismatch/)
    assert.equal(version(), '1.0.0', 'a failed update leaves the installed version in place')

    r = setup('uninstall')
    assert.equal(r.status, 1, 'uninstall without a terminal needs --yes')
    r = setup('uninstall', '--yes')
    assert.equal(r.status, 0, r.stderr)
    assert.ok(!fs.existsSync(bin))
    assert.ok(!fs.existsSync(path.join(prefix, 'lib/templaitor')))

    r = spawnSync('sh', [SETUP], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    assert.equal(r.status, 2, 'no action and no terminal → usage')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

test('setup.sh: helm --domain sets the base URL and an ingress with TLS', { skip: process.platform === 'win32' && 'needs a POSIX shell' }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-helm-'))
  const log = path.join(tmp, 'helm.log')
  // A fake helm: no release installed; records each call and the values files it gets
  fs.mkdirSync(path.join(tmp, 'bin'))
  fs.writeFileSync(path.join(tmp, 'bin/helm'), `#!/bin/sh
case "$1" in status) exit 1 ;; esac
echo "helm $*" >> "${log}"
for a in "$@"; do [ "$prev" = --values ] && cat "$a" >> "${log}"; prev="$a"; done
exit 0
`, { mode: 0o755 })
  const env = { ...process.env, PATH: `${path.join(tmp, 'bin')}:${process.env.PATH}`, NO_COLOR: '1' }
  const setup = (...argv) => spawnSync('sh', [SETUP, ...argv], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  try {
    let r = setup('install', '--method', 'helm', '--domain', 'HTTPS://Templaitor.Example.com/setup/', '--cluster-issuer', 'letsencrypt', '-y')
    assert.equal(r.status, 0, r.stderr)
    const calls = fs.readFileSync(log, 'utf8')
    assert.match(calls, /^helm install templaitor \S+ -n templaitor .*--values /m)
    assert.match(calls, /baseUrl: "https:\/\/templaitor\.example\.com"/)
    assert.match(calls, /enabled: true/)
    assert.match(calls, /cert-manager\.io\/cluster-issuer: "letsencrypt"/)
    assert.match(calls, /- host: "templaitor\.example\.com"\n\s+paths:\n\s+- path: \/\n\s+pathType: Prefix/)
    assert.match(calls, /- hosts: \["templaitor\.example\.com"\]\n\s+secretName: "templaitor-tls"/)
    assert.match(r.stderr, /URL: https:\/\/templaitor\.example\.com/)

    fs.rmSync(log)
    r = setup('install', '--method', 'helm', '--domain', 'localhost', '-y')
    assert.equal(r.status, 1)
    assert.match(r.stderr, /Not a domain: localhost/)
    assert.ok(!fs.existsSync(log), 'helm is not called with a bad domain')

    r = setup('install', '--method', 'helm', '-y')
    assert.equal(r.status, 0, r.stderr)
    assert.doesNotMatch(fs.readFileSync(log, 'utf8'), /--values/, 'no domain → the chart defaults')
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
})

// A cluster for the certificate detection: `kubectl` answers from `cluster`, a list of [pattern, output]
// (patterns of `case`, on the arguments); anything else fails, as for a missing resource or permission.
const skipTls = process.platform === 'win32' || !has('openssl') ? 'needs a POSIX shell and openssl' : false
function fakeCluster({ cluster = [], installed = '' } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-tls-'))
  const bin = path.join(tmp, 'bin')
  const log = path.join(tmp, 'calls.log')
  fs.mkdirSync(bin)
  fs.writeFileSync(path.join(bin, 'helm'), `#!/bin/sh
case "$1" in status) [ -f "${tmp}/installed" ]; exit ;; get) cat "${tmp}/release" 2>/dev/null; exit ;; list) exit 0 ;; esac
echo "helm $*" >> "${log}"
for a in "$@"; do [ "$prev" = --values ] && cat "$a" >> "${log}"; prev="$a"; done
exit 0
`, { mode: 0o755 })
  if (installed) for (const f of ['installed', 'release']) fs.writeFileSync(path.join(tmp, f), installed)
  const cases = cluster.map(([pattern, out], i) => {
    fs.writeFileSync(path.join(tmp, `out${i}`), out)
    return `  ${pattern}) cat "${tmp}/out${i}"; exit 0 ;;`
  })
  fs.writeFileSync(path.join(bin, 'kubectl'), `#!/bin/sh
case "$*" in
  apply*) echo "kubectl $*" >> "${log}"; cat "$3" >> "${log}"; exit 0 ;;
  wait*) exit 0 ;;
${cases.join('\n')}
esac
exit 1
`, { mode: 0o755 })
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, NO_COLOR: '1' }
  delete env.TEMPLAITOR_CLUSTER_ISSUER
  return {
    tmp,
    run(action, ...argv) {
      fs.rmSync(log, { force: true })
      const r = spawnSync('sh', [SETUP, action, '--method', 'helm', '--domain', 'mail.example.com', '-y', ...argv], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
      return { ...r, calls: fs.existsSync(log) ? fs.readFileSync(log, 'utf8') : '' }
    },
    clean: () => fs.rmSync(tmp, { recursive: true, force: true }),
  }
}
/** The certificate of a TLS secret, as kubectl prints `.data.tls\.crt` */
function certificate(name, days = 30) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-crt-'))
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'k'), '-out', path.join(dir, 'c'),
      '-days', String(days), '-subj', '/CN=test', '-addext', `subjectAltName=DNS:${name}`], { stdio: 'ignore' })
    return fs.readFileSync(path.join(dir, 'c')).toString('base64')
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
}
const RESOLVER = [`'get daemonsets -A'*`, '["--entryPoints.web.address=:8000","--certificatesresolvers.letsencrypt.acme.httpchallenge.entrypoint=web"]\n']
const RELEASE = 'config:\n  baseUrl: https://old.example.com\ningress:\n  annotations:\n    cert-manager.io/cluster-issuer: le\n'
const CLASS = [`'get ingressclass -o'*`, 'traefik true\n']
const ISSUERS = [`'get clusterissuers.cert-manager.io -o'*`, 'le-staging\nle\n']

test('setup.sh: helm finds the certificate of the ingress in the cluster', { skip: skipTls }, () => {
  const wildcard = certificate('*.example.com')
  const secrets = (ns, name, crt) => [[`'get secrets -n ${ns} '*`, name], [`'get secret -n ${ns} ${name} '*tls*crt*`, crt]]
  const check = (options, fn) => { const c = fakeCluster(options); try { fn(c) } finally { c.clean() } }

  // Traefik with its own ACME resolver, run as a DaemonSet
  check({ cluster: [CLASS, RESOLVER] }, (c) => {
    const { status, stderr, calls } = c.run('install')
    assert.equal(status, 0, stderr)
    assert.match(calls, /className: "traefik"/)
    assert.match(calls, /router\.tls\.certresolver: "letsencrypt"/)
    assert.match(calls, /router\.entrypoints: "websecure"/)
    assert.match(calls, /- hosts: \["mail\.example\.com"\]/)
    assert.doesNotMatch(calls, /secretName|cluster-issuer|null/)
  })
  // … which is of no use to another ingress controller
  check({ cluster: [[`'get ingressclass -o'*`, 'nginx true\n'], [`'get ingressclass nginx'*`, 'k8s.io/ingress-nginx'], RESOLVER] }, (c) => {
    const { status, stderr, calls } = c.run('install')
    assert.equal(status, 1)
    assert.match(stderr, /needs a certificate: use --letsencrypt/)
    assert.equal(calls, '', 'helm is not called without a certificate')
  })
  // a secret that covers the domain comes first; not an expired one, nor one for other names
  check({ cluster: [CLASS, RESOLVER, ISSUERS, ...secrets('templaitor', 'wild', wildcard)] }, (c) => {
    const { calls } = c.run('install')
    assert.match(calls, /secretName: "wild"/)
    assert.match(calls, /annotations: \{\}/)
  })
  check({ cluster: [CLASS, ISSUERS, ...secrets('templaitor', 'other', certificate('*.example.org'))] }, (c) => {
    const { calls } = c.run('install')
    assert.match(calls, /cluster-issuer: "le"/, 'the ClusterIssuer that is not for staging')
    assert.match(calls, /secretName: "templaitor-tls"/)
  })
  // Traefik's default certificate
  check({ cluster: [CLASS, [`'get tlsstores.traefik.io'*`, 'kube-system default wild\n'], [`'get secret -n kube-system wild '*`, wildcard]] }, (c) => {
    const { calls } = c.run('install')
    assert.match(calls, /router\.tls: "true"/)
    assert.doesNotMatch(calls, /secretName|certresolver/)
  })
  // the secret cert-manager left from a previous install keeps its issuer (it would not be renewed otherwise)
  check({ installed: RELEASE, cluster: [CLASS, ISSUERS, [`'get secret -n templaitor templaitor-tls '*issuer-kind*`, 'ClusterIssuer mine'],
    [`'get clusterissuers.cert-manager.io mine '*`, 'x'], ...secrets('templaitor', 'templaitor-tls', wildcard)] }, (c) => {
    const { calls } = c.run('reinstall')
    assert.match(calls, /cluster-issuer: "mine"/)
  })
  // a reinstall without a certificate stops before uninstalling; the secret of another namespace is named
  check({ installed: RELEASE, cluster: [CLASS, [`'get secrets -A '*`, 'web wild\n'], [`'get secret -n web wild '*`, wildcard]] }, (c) => {
    const { status, stderr, calls } = c.run('reinstall')
    assert.equal(status, 1)
    assert.match(stderr, /web\/wild covers it/)
    assert.equal(calls, '')
  })
})

test('setup.sh: helm certificate options', { skip: skipTls }, () => {
  const c = fakeCluster({ installed: RELEASE, cluster: [CLASS] })
  try {
    // an upgrade reuses the values of the release: what the previous certificate needed is removed
    let r = c.run('update', '--tls-certresolver', 'le')
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.calls, /cert-manager\.io\/cluster-issuer: null/)
    assert.match(r.calls, /certresolver: "le"/)
    r = c.run('update', '--no-tls')
    assert.match(r.calls, /cluster-issuer: null/)
    assert.doesNotMatch(r.calls, /router/, 'only what the release has')
    assert.match(r.calls, /tls: \[\]/)

    const values = path.join(c.tmp, 'values.yaml')
    fs.writeFileSync(values, 'ingress:\n  tls:\n    - secretName: mine\n')
    r = c.run('update', '--values', values)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.calls.match(/tls:/g).length, 1, 'only the one of the file')

    r = c.run('update', '--letsencrypt', '--acme-email', 'ops@example.com')
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.calls, /helm upgrade --install cert-manager oci:\S+ --version v[\d.]+/)
    assert.match(r.calls, /kind: ClusterIssuer[\s\S]*email: "ops@example\.com"[\s\S]*ingressClassName: "traefik"/)
    assert.match(r.calls, /cluster-issuer: "letsencrypt-prod"/)

    for (const [argv, error] of [
      [['--no-tls', '--tls-secret', 'x'], /Use only one of/],
      [['--tls-secret', 'a"b'], /Invalid name/],
      [['--letsencrypt', '--acme-email', 'nope'], /Invalid email/],
    ]) {
      r = c.run('update', ...argv)
      assert.equal(r.status, 1)
      assert.match(r.stderr, error)
      assert.equal(r.calls, '')
    }
  } finally { c.clean() }
})

// The setup token, read from the log of a real start (`serve` prints it) through a stand-in docker and kubectl
const SERVE = fs.readFileSync(path.resolve(import.meta.dirname, '../src/service/serve.js'), 'utf8')
const TOKEN = crypto.randomBytes(32).toString('base64url')
const banner = (t = TOKEN) => `\n✎ templaitor service → https://mail.example.com (listening on 0.0.0.0:3000)\n` +
  SERVE.match(/console\.log\(`(\n {2}┌─ Setup[\s\S]*?)`\)/)[1].replace('${config.baseUrl}', 'https://mail.example.com').replace('${service.setupToken}', t) + '\n  data: /data · database: sqlite\n'
const quoted = (s) => `'${s.replace(/'/g, `'\\''`)}'`
/** With a terminal (`script` gives it one) or without it */
function runSetup(argv, env, tty) {
  if (!tty) return spawnSync('sh', [SETUP, ...argv], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).stderr
  return spawnSync('script', ['-qec', ['sh', SETUP, ...argv].map(quoted).join(' '), '/dev/null'], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).stdout
}
const skipToken = process.platform !== 'linux' || !has('script') ? 'needs script(1) of util-linux' : false

test('setup.sh: shows the setup token of an instance without an owner', { skip: skipToken }, () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tpl-token-'))
  try {
    const bin = path.join(tmp, 'bin')
    const log = path.join(tmp, 'log')
    const recent = path.join(tmp, 'recent')
    fs.mkdirSync(bin)
    // `logs --since=1h` → the last hour only
    const logs = `case "$*" in *--since=1h*) cat "${recent}" ;; *) cat "${log}" ;; esac; exit 0`
    fs.writeFileSync(path.join(bin, 'docker'), `#!/bin/sh\ncase "$1" in logs) ${logs} ;; container) exit 1 ;; esac\nexit 0\n`, { mode: 0o755 })
    fs.writeFileSync(path.join(bin, 'helm'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
    fs.writeFileSync(path.join(bin, 'kubectl'), `#!/bin/sh
case "$1" in
  get) case "$2" in pods) printf 'pod/templaitor-old\\npod/templaitor-new\\n' ;; *) exit 1 ;; esac ;;
  logs) case "$*" in *templaitor-new*) ${logs} ;; *) exit 1 ;; esac ;;
esac
`, { mode: 0o755 })
    const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, NO_COLOR: '1', XDG_CONFIG_HOME: tmp }
    const write = (all, lastHour = all) => { fs.writeFileSync(log, all); fs.writeFileSync(recent, lastHour) }

    for (const argv of [['install', '--method', 'docker'], ['update', '--method', 'helm', '--values', '/dev/null', '-y'], ['status']]) {
      const name = argv.join(' ')
      write(banner('x'.repeat(43)) + banner())
      let out = runSetup(argv, env, true)
      assert.match(out, /has no owner yet: open https:\/\/mail\.example\.com\/setup\//, name)
      assert.ok(out.includes(`Setup token: ${TOKEN}`), `${name}: the last one printed\n${out}`)
      // the output of a script or a CI job may be public: the command, not the token
      out = runSetup(argv, env, false)
      assert.ok(!out.includes(TOKEN), `${name}: no token without a terminal`)
      assert.match(out, /logs .*\| grep -A4 'has no owner'/, name)
      // claimed, or with an owner from the start
      write(`${banner()}templaitor owner: ops@example.com (setup completed)\n`)
      assert.doesNotMatch(runSetup(argv, env, true), /no owner/, name)
      write(`${banner()}\n✎ templaitor service → https://mail.example.com (listening on 0.0.0.0:3000)\n`)
      assert.doesNotMatch(runSetup(argv, env, true), /no owner/, name)
      // more than an hour ago
      write(banner(), '')
      out = runSetup(argv, env, true)
      assert.match(out, /token has expired[\s\S]*restart/, name)
      assert.ok(!out.includes(TOKEN), name)
    }
  } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
})
