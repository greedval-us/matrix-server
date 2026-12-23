import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'

function deriveKey(password: string, salt: Buffer) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, keyLength, scryptOptions, (error, key) => error ? reject(error) : resolve(key))
  })
}

const scryptOptions = { N: 32_768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 }
const saltLength = 16
const keyLength = 64
const sessionSeconds = 8 * 60 * 60
const cookieName = '__Host-matrix-admin'
const maxSessions = 32
const loginWindowMs = 5 * 60 * 1000
const loginAttempts = 5
const maxTrackedAddresses = 1024
const maxActiveVerifications = 2

export function isValidPassword(password: unknown): password is string {
  return typeof password === 'string' && password.length > 0 && Buffer.byteLength(password, 'utf8') <= 1024
}

function decodeHash(hash: unknown) {
  if (typeof hash !== 'string') return
  const match = /^scrypt:([A-Za-z0-9_-]{22}):([A-Za-z0-9_-]{86})$/.exec(hash)
  if (!match) return
  const [, encodedSalt = '', encodedDigest = ''] = match
  const salt = Buffer.from(encodedSalt, 'base64url')
  const digest = Buffer.from(encodedDigest, 'base64url')
  if (salt.length !== saltLength || digest.length !== keyLength
    || salt.toString('base64url') !== encodedSalt || digest.toString('base64url') !== encodedDigest) return
  return { salt, digest }
}

export function isPasswordHash(hash: unknown): hash is string {
  return Boolean(decodeHash(hash))
}

export async function hashPassword(password: string) {
  if (!isValidPassword(password)) throw new TypeError('Invalid web admin password')
  const salt = randomBytes(saltLength)
  const digest = await deriveKey(password, salt)
  return ['scrypt', salt.toString('base64url'), digest.toString('base64url')].join(':')
}

export async function verifyPassword(password: string, hash: string) {
  const credentials = decodeHash(hash)
  if (!credentials || !isValidPassword(password)) return false
  const candidate = await deriveKey(password, credentials.salt)
  return timingSafeEqual(candidate, credentials.digest)
}

function sessionToken(cookie?: string) {
  const prefix = cookieName + '='
  const matches = (cookie || '').split(';').map(value => value.trim()).filter(value => value.startsWith(prefix))
  if (matches.length !== 1 || !matches[0]) return
  const token = matches[0].slice(prefix.length)
  return /^[A-Za-z0-9_-]{43}$/.test(token) ? token : undefined
}

function sessionCookie(token: string, maxAge: number) {
  return `${cookieName}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAge}`
}

export function createSessions(now: () => number) {
  const sessions = new Map<string, number>()
  return {
    authenticated(cookie?: string) {
      const token = sessionToken(cookie)
      if (!token) return false
      if ((sessions.get(token) ?? 0) > now()) return true
      sessions.delete(token)
      return false
    },
    start(previousCookie?: string) {
      const previous = sessionToken(previousCookie)
      if (previous) sessions.delete(previous)
      const startedAt = now()
      for (const [token, expires] of sessions) if (expires <= startedAt) sessions.delete(token)
      if (sessions.size >= maxSessions) {
        const oldest = sessions.keys().next()
        if (!oldest.done) sessions.delete(oldest.value)
      }
      const token = randomBytes(32).toString('base64url')
      sessions.set(token, startedAt + sessionSeconds * 1000)
      return sessionCookie(token, sessionSeconds)
    },
    end(cookie?: string) {
      const token = sessionToken(cookie)
      if (token) sessions.delete(token)
      return sessionCookie('', 0)
    },
  }
}

export function createLoginLimiter(now: () => number) {
  const addresses = new Map<string, { attempts: number; expires: number }>()
  let active = 0
  return (address: string) => {
    const startedAt = now()
    for (const [key, entry] of addresses) if (entry.expires <= startedAt) addresses.delete(key)
    let entry = addresses.get(address)
    if (entry && entry.attempts >= loginAttempts) return { retryAfter: Math.ceil((entry.expires - startedAt) / 1000) }
    if (active >= maxActiveVerifications) return { retryAfter: 1 }
    if (!entry) {
      if (addresses.size >= maxTrackedAddresses) return { retryAfter: Math.ceil(loginWindowMs / 1000) }
      entry = { attempts: 0, expires: startedAt + loginWindowMs }
      addresses.set(address, entry)
    }
    entry.attempts++
    active++
    return {
      finish(accepted: boolean) {
        active--
        if (accepted && addresses.get(address) === entry) addresses.delete(address)
      },
    }
  }
}
