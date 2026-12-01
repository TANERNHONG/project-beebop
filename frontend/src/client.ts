import { UserManager, WebStorageStateStore } from 'oidc-client-ts'
import { demoAudio, demoDownload, demoRequest } from './demo'

const issuer = import.meta.env.VITE_OIDC_ISSUER
const base = import.meta.env.VITE_API_BASE || '/api'
export const demo = import.meta.env.DEV && !issuer
export const identity = issuer ? new UserManager({
  authority: issuer,
  client_id: import.meta.env.VITE_OIDC_CLIENT_ID || 'beebop',
  redirect_uri: window.location.origin + '/',
  post_logout_redirect_uri: window.location.origin + '/',
  response_type: 'code',
  scope: 'openid profile',
  acr_values: import.meta.env.VITE_OIDC_ACR_VALUES || '2',
  automaticSilentRenew: true,
  loadUserInfo: false,
  userStore: new WebStorageStateStore({ store: window.sessionStorage }),
  stateStore: new WebStorageStateStore({ store: window.sessionStorage }),
}) : null

function keycloakLinks() {
  if (!issuer) return null
  const url = new URL(issuer, location.origin)
  const realm = url.pathname.match(/^(.*)\/realms\/[^/]+\/?$/)
  if (!realm || !['https:', 'http:'].includes(url.protocol)) return null
  const account = url.origin + url.pathname.replace(/\/$/, '') + '/account/'
  return {
    account,
    factors: account + 'account-security/signing-in',
    sessions: account + 'account-security/device-activity',
    admin: url.origin + realm[1] + '/admin/',
  }
}

export const accountLinks = keycloakLinks()

let accessToken: string | undefined
export const setToken = (token?: string) => { accessToken = token }

async function fetchApi(path: string, options?: RequestInit) {
  const headers = new Headers(options?.headers)
  if (accessToken) headers.set('Authorization', `Bearer ${accessToken}`)
  if (options?.body && !(options.body instanceof FormData)) headers.set('Content-Type', 'application/json')
  const response = await fetch(base + path, { ...options, headers })
  if (!response.ok) {
    const payload = await response.json().catch(() => null)
    throw new Error(typeof payload?.detail === 'string' ? payload.detail : `Request failed (${response.status})`)
  }
  return response
}

export async function request<T>(path: string, options?: RequestInit): Promise<T> {
  if (demo) return demoRequest<T>(path, options)
  const response = await fetchApi(path, options)
  return response.status === 204 ? undefined as T : response.json()
}

export function audioUrl(id: string) {
  return demo ? demoAudio(id) : `${base}/audio/${encodeURIComponent(id)}`
}

export async function download(path: string) {
  if (demo) return demoDownload(path)
  const response = await fetchApi(path)
  const filename = response.headers.get('Content-Disposition')?.match(/filename\*=UTF-8''([^;]+)$/)?.[1]
  saveBlob(await response.blob(), filename ? decodeURIComponent(filename) : 'beebop-export')
}

export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}
