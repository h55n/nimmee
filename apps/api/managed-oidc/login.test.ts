import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, sign } from 'node:crypto'
import test from 'node:test'
import type { CustomFetch } from 'openid-client'
import { createLogin } from './login.ts'

const config = {
  issuer: 'https://issuer.example',
  clientId: 'nimmee',
  redirectUri: 'https://app.example/callback',
  authorizationEndpoint: 'https://issuer.example/authorize',
  tokenEndpoint: 'https://issuer.example/token',
  jwksUri: 'https://issuer.example/keys',
}
const binding = 'a'.repeat(64)
const key = generateKeyPairSync('rsa', { modulusLength: 2048 })
const other = generateKeyPairSync('rsa', { modulusLength: 2048 })
const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')

async function fixture(overrides: object = {}, signer = key.privateKey, algorithm: 'RS256' | 'RS512' = 'RS256', onExchange = () => {}) {
  let authorization: URL
  let exchanges = 0
  const transport: CustomFetch = async (url, options) => {
    if (String(url) === config.jwksUri) {
      return Response.json({ keys: [{ ...key.publicKey.export({ format: 'jwk' }), kid: 'test', alg: algorithm }] })
    }
    assert.equal(String(url), config.tokenEndpoint)
    exchanges++
    onExchange()
    const form = new URLSearchParams(String(options.body))
    assert.equal(form.get('redirect_uri'), config.redirectUri)
    assert.equal(form.get('client_id'), config.clientId)
    assert.equal(form.get('code'), 'example')
    const verifier = form.get('code_verifier')
    assert.ok(verifier)
    assert.equal(createHash('sha256').update(verifier).digest('base64url'), authorization.searchParams.get('code_challenge'))
    const now = Math.floor(Date.now() / 1000)
    const claims = {
      iss: config.issuer, aud: config.clientId, sub: 'example-subject',
      nonce: authorization.searchParams.get('nonce'), iat: now, exp: now + 300,
      ...overrides,
    }
    const input = [encode({ alg: algorithm, kid: 'test' }), encode(claims)].join('.')
    const signature = sign(algorithm === 'RS256' ? 'sha256' : 'sha512', Buffer.from(input), signer).toString('base64url')
    return Response.json({ access_token: 'fixture', token_type: 'Bearer', id_token: input + '.' + signature })
  }
  const login = createLogin(config, transport)
  authorization = await login.begin(binding)
  const params = authorization.searchParams
  assert.equal(params.get('code_challenge_method'), 'S256')
  assert.ok(params.get('nonce'))
  const state = params.get('state')
  assert.ok(state)
  const callback = new URL(config.redirectUri)
  callback.search = new URLSearchParams({ code: 'example', state, iss: config.issuer }).toString()
  return { login, callback, exchanges: () => exchanges }
}

test('only one concurrent callback resolves the verified identity', async () => {
  const { login, callback, exchanges } = await fixture()
  const results = await Promise.allSettled([login.finish(binding, callback), login.finish(binding, callback)])
  const accepted = results.filter(result => result.status === 'fulfilled')
  assert.deepEqual(accepted.map(result => result.value), [{ issuer: config.issuer, subject: 'example-subject' }])
  await assert.rejects(login.finish(binding, callback))
  assert.equal(exchanges(), 1)
})

for (const [name, claims] of Object.entries({
  issuer: { iss: 'https://other.example' },
  audience: { aud: 'other' },
  nonce: { nonce: 'other' },
  expiry: { exp: 1 },
  subject: { sub: '' },
  authorizedParty: { azp: 'foreign' },
  multipleAudiences: { aud: [config.clientId,'foreign'] },
  future: { iat: Math.floor(Date.now()/1000) + 600 },
})) {
  test('rejects invalid ' + name, async () => {
    const { login, callback, exchanges } = await fixture(claims)
    await assert.rejects(login.finish(binding, callback))
    assert.equal(exchanges(), 1)
  })
}

test('rejects an ID token signed by an unknown key', async () => {
  const { login, callback, exchanges } = await fixture({}, other.privateKey)
  await assert.rejects(login.finish(binding, callback))
  assert.equal(exchanges(), 1)
})

for (const reason of ['binding', 'redirect', 'callback issuer']) {
  test('rejects wrong ' + reason + ' before exchange', async () => {
    const { login, callback, exchanges } = await fixture()
    if (reason === 'redirect') callback.hostname = 'other.example'
    if (reason === 'callback issuer') callback.searchParams.set('iss', 'https://other.example')
    await assert.rejects(login.finish(reason === 'binding' ? 'b'.repeat(64) : binding, callback))
    assert.equal(exchanges(), 0)
  })
}

test('an ambiguous exchange consumes the attempt and hides provider details', async () => {
  let calls = 0
  const login = createLogin(config, async () => {
    calls++
    throw Error('synthetic unavailable peer')
  })
  const url = await login.begin(binding)
  const callback = new URL(config.redirectUri)
  callback.searchParams.set('state', url.searchParams.get('state')!)
  callback.searchParams.set('code', 'example')
  for (let n = 0; n < 2; n++) {
    await assert.rejects(login.finish(binding, callback), {message:'Sign-in unavailable'})
  }
  assert.equal(calls, 1)
})

test('duplicate response parameters never start an exchange', async () => {
  const {login, callback, exchanges} = await fixture()
  callback.searchParams.append('code', 'duplicate')
  await assert.rejects(login.finish(binding, callback))
  assert.equal(exchanges(), 0)
})

test('a newly configured adapter uses the rotated issuer key', async () => {
  const login = createLogin(config, async (url) => {
    if (url === config.jwksUri) {
      return Response.json({keys:[{...other.publicKey.export({format:'jwk'}), kid:'rotated', alg:'RS256'}]})
    }
    assert.equal(url, config.tokenEndpoint)
    const now = Math.floor(Date.now()/1000)
    const claims = {iss:config.issuer, sub:'subject', aud:config.clientId, iat:now, exp:now+300, nonce}
    const content = encode({alg:'RS256', kid:'rotated'}) + '.' + encode(claims)
    const signature = sign('sha256', Buffer.from(content), other.privateKey).toString('base64url')
    return Response.json({access_token:'fixture', token_type:'Bearer', id_token:content+'.'+signature})
  })
  const url = await login.begin(binding)
  const nonce = url.searchParams.get('nonce')
  const callback = new URL(config.redirectUri)
  callback.searchParams.set('state', url.searchParams.get('state')!)
  callback.searchParams.set('code','example')
  assert.deepEqual(await login.finish(binding,callback), {issuer:config.issuer,subject:'subject'})
})

test('requires HTTPS and a unique browser binding format', async () => {
  for (const field of ['issuer','redirectUri','authorizationEndpoint','tokenEndpoint','jwksUri']) {
    assert.throws(()=>createLogin({...config,[field]:'http://invalid.example'}))
  }
  await assert.rejects(createLogin(config).begin(''))
})

test('an attempt expires exactly at five minutes without exchanging the code', async t => {
  let elapsed = 0
  t.mock.method(performance, 'now', () => elapsed)
  const {login,callback,exchanges} = await fixture()
  elapsed = 300_000
  await assert.rejects(login.finish(binding,callback), {message:'Sign-in unavailable'})
  assert.equal(exchanges(),0)
})

test('expiry during exchange withholds the result and consumes the attempt', async t => {
  let elapsed = 0
  t.mock.method(performance, 'now', () => elapsed)
  const {login,callback,exchanges} = await fixture({},key.privateKey,'RS256',()=>{elapsed=300_000})
  elapsed = 299_999
  await assert.rejects(login.finish(binding,callback), {message:'Sign-in unavailable'})
  await assert.rejects(login.finish(binding,callback))
  assert.equal(exchanges(),1)
})

test('pending capacity is bounded and expired slots can be reclaimed', async t => {
  let elapsed = 0
  t.mock.method(performance,'now',()=>elapsed)
  const login = createLogin(config)
  const attempts = await Promise.allSettled(Array.from({length:1025},()=>login.begin(binding)))
  assert.equal(attempts.filter(result=>result.status==='fulfilled').length,1024)
  await assert.rejects(login.begin(binding), {message:'Sign-in unavailable'})
  elapsed = 300_000
  await login.begin(binding)
})

test('a replacement adapter cannot process an outstanding callback', async () => {
  const {login,callback,exchanges} = await fixture()
  let calls = 0
  const replacement = createLogin(config,async()=>{calls++;throw Error('unexpected exchange')})
  await assert.rejects(replacement.finish(binding,callback))
  assert.equal(calls,0)
  assert.deepEqual(await login.finish(binding,callback),{issuer:config.issuer,subject:'example-subject'})
  assert.equal(exchanges(),1)
})

test('rejects a correctly signed response outside the registered algorithm', async () => {
  const {login,callback,exchanges} = await fixture({},key.privateKey,'RS512')
  await assert.rejects(login.finish(binding,callback),{message:'Sign-in unavailable'})
  assert.equal(exchanges(),1)
})
