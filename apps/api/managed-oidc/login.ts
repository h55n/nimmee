import * as oidc from 'openid-client'

export interface LoginSettings {
  issuer: string
  clientId: string
  redirectUri: string
  authorizationEndpoint: string
  tokenEndpoint: string
  jwksUri: string
}

function deny(): never { throw new Error('Sign-in unavailable') }

function checkUrl(value: string) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
      (url.href !== value && url.origin !== value) || value.includes('?') || value.includes('#')) deny()
}

export function createLogin(settings: LoginSettings, transport?: oidc.CustomFetch) {
  const {issuer, clientId, redirectUri, authorizationEndpoint, tokenEndpoint, jwksUri} = settings
  for (const url of [issuer, redirectUri, authorizationEndpoint, tokenEndpoint, jwksUri]) checkUrl(url)
  if (!clientId || clientId.trim() !== clientId || new URL(redirectUri).href !== redirectUri) deny()
  const config = new oidc.Configuration({
    issuer, authorization_endpoint: authorizationEndpoint, token_endpoint: tokenEndpoint, jwks_uri: jwksUri
  }, clientId, {id_token_signed_response_alg:'RS256', token_endpoint_auth_method:'none'}, oidc.None())
  if (transport) config[oidc.customFetch] = transport
  config.timeout = 10
  oidc.enableNonRepudiationChecks(config)
  const pending = new Map<string, {binding:string, nonce:string, verifier:string, until:number}>()
  const valid = (binding:string) => typeof binding === 'string' && /^[0-9a-f]{64}$/u.test(binding)
  async function begin(binding:string) {
    if (!valid(binding)) deny()
    const verifier = oidc.randomPKCECodeVerifier()
    const challenge = await oidc.calculatePKCECodeChallenge(verifier)
    const now = performance.now()
    for (const [key, flow] of pending) if (flow.until <= now) pending.delete(key)
    if (pending.size >= 1024) deny()
    const state = oidc.randomState()
    const nonce = oidc.randomNonce()
    const url = oidc.buildAuthorizationUrl(config, {
      redirect_uri:redirectUri, response_type:'code', scope:'openid', state, nonce,
      code_challenge:challenge, code_challenge_method:'S256'
    })
    pending.set(state, {binding, nonce, verifier, until:now + 300_000})
    return url
  }
  async function finish(binding:string, callback:URL) {
    try {
      const url = new URL(callback.href)
      if (!valid(binding) || url.href.split('?')[0] !== redirectUri || url.href.includes('#')) deny()
      const params = url.searchParams
      const state = params.get('state')
      if (!state || !params.get('code') || params.has('error') ||
          [...params.keys()].some(key=>params.getAll(key).length !== 1)) deny()
      const flow = pending.get(state)
      if (!flow || binding !== flow.binding) deny()
      pending.delete(state)
      if (performance.now() >= flow.until) deny()
      const tokens = await oidc.authorizationCodeGrant(config, url, {
        expectedState:state, expectedNonce:flow.nonce, pkceCodeVerifier:flow.verifier, idTokenExpected:true
      })
      const claims = tokens.claims()
      if (!claims || claims.iss !== issuer || claims.aud !== clientId ||
          (claims.azp !== undefined && claims.azp !== clientId) ||
          typeof claims.sub !== 'string' || !/^[\x21-\x7e]{1,255}$/u.test(claims.sub) ||
          !Number.isSafeInteger(claims.iat) || claims.iat > Date.now()/1000 + 30 ||
          claims.exp <= Date.now()/1000 || performance.now() >= flow.until) deny()
      return Object.freeze({issuer, subject:claims.sub})
    } catch { return deny() }
  }
  return Object.freeze({begin, finish})
}
