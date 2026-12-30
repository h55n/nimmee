import assert from 'node:assert/strict'
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { createLogin } from '../managed-oidc/login.ts'

const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')

export async function signedAttempt(subject: string, issuer = 'https://issuer.example') {
  const config = {
    issuer,
    clientId: 'nimmee',
    redirectUri: 'https://app.example/callback',
    authorizationEndpoint: new URL('authorize', issuer).href,
    tokenEndpoint: new URL('token', issuer).href,
    jwksUri: new URL('keys', issuer).href,
  }
  const key = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const binding = randomBytes(32).toString('hex')
  const code = randomBytes(32).toString('base64url')
  const header = { alg: 'RS256', kid: 'fixture' }
  const login = createLogin(config, async (url, options) => {
    if (String(url) === config.jwksUri) {
      return Response.json({ keys: [{ ...key.publicKey.export({ format: 'jwk' }), ...header }] })
    }
    assert.equal(String(url), config.tokenEndpoint)
    const form = new URLSearchParams(String(options.body))
    assert.equal(form.get('redirect_uri'), config.redirectUri)
    assert.equal(form.get('client_id'), config.clientId)
    assert.equal(form.get('code'), code)
    const verifier = form.get('code_verifier')
    assert.ok(verifier)
    assert.equal(createHash('sha256').update(verifier).digest('base64url'), challenge)
    const now = Math.floor(Date.now() / 1000)
    const claims = { iss: issuer, aud: config.clientId, sub: subject, nonce, iat: now, exp: now + 300 }
    const input = [encode(header), encode(claims)].join('.')
    const signature = sign('sha256', Buffer.from(input), key.privateKey).toString('base64url')
    return Response.json({ access_token: 'fixture', token_type: 'Bearer', id_token: input + '.' + signature })
  })
  const { searchParams } = await login.begin(binding)
  const state = searchParams.get('state')
  const nonce = searchParams.get('nonce')
  const challenge = searchParams.get('code_challenge')
  assert.ok(state && nonce && challenge)
  assert.equal(searchParams.get('code_challenge_method'), 'S256')
  const callback = new URL(config.redirectUri)
  callback.search = new URLSearchParams({ code, state, iss: issuer }).toString()
  return { login, binding, callback }
}
