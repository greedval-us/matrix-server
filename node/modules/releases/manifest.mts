import type { ReleaseTarget__Output as Target } from '../../../.cache/proto/matrix/releases/v1/ReleaseTarget.ts'
import type { Release__Output as Release } from '../../../.cache/proto/matrix/releases/v1/Release.ts'
import type { DownloadRequest__Output as DownloadRequest } from '../../../.cache/proto/matrix/releases/v1/DownloadRequest.ts'
import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import path from 'node:path'
import grpc from '@grpc/grpc-js'
import { ApplicationError } from '../../core/errors.mts'

type VersionedTarget = Target & { version: string }
export type ManifestEntry = Release & { file: string }
type Manifest = { schema: 1; releases: ManifestEntry[] }

export const MAX_RELEASE_BYTES = 2 * 1024 * 1024 * 1024
export const RELEASE_CHUNK_BYTES = 256 * 1024
const MAX_MANIFEST_BYTES = 64 * 1024
const VERSION = /^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$/
const HASH = /^[0-9a-f]{64}$/
const invalid = () => new ApplicationError(grpc.status.INVALID_ARGUMENT, 'Invalid application release selector or metadata')
export const invalidStorage = () => new ApplicationError(grpc.status.FAILED_PRECONDITION, 'Published application release is invalid')
export const missing = () => new ApplicationError(grpc.status.NOT_FOUND, 'Application release is not published')
const isMissing = (error: unknown) => error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT'
export const releaseError = (error: unknown) => error instanceof ApplicationError ? error
  : isMissing(error) ? missing() : invalidStorage()

export function validateTarget(value: Target) {
  const { platform, arch, kind } = value ?? {}
  if (!(platform === 'win32' && ['x64', 'arm64', 'ia32'].includes(arch) && kind === 'portable')
    && !(platform === 'linux' && ['x64', 'arm64'].includes(arch) && kind === 'appimage')) throw invalid()
  return { platform, arch, kind }
}

export function validateVersion(value: unknown) {
  if (typeof value !== 'string' || !VERSION.test(value)) throw invalid()
  return value
}

export function validateNotes(value = '') {
  if (typeof value !== 'string' || Buffer.byteLength(value) > 8000 || value.includes('\0')) throw invalid()
  return value
}

export const targetKey = (value: Target) => `${value.platform}/${value.arch}/${value.kind}`
export const releaseName = (value: VersionedTarget) => `model 404.${value.kind === 'portable' ? 'exe' : 'AppImage'}`
// Existing manifests keep their original public names, including cached download headers.
const legacyReleaseName = (value: VersionedTarget) => `Matrix-${value.version}-${value.platform}-${value.arch}-${value.kind}.${value.kind === 'portable' ? 'exe' : 'AppImage'}`
export const artifactName = (value: DownloadRequest) => `${value.version}-${value.platform}-${value.arch}-${value.kind}-${value.sha256}.bin`
export function publicRelease({ file: _file, ...release }: ManifestEntry) { return release }

export async function verifyDirectory(directory: string) {
  const info = await lstat(directory)
  const actual = await realpath(directory)
  const same = process.platform === 'win32' ? actual.toLowerCase() === directory.toLowerCase() : actual === directory
  if (!info.isDirectory() || info.isSymbolicLink() || !same) throw invalidStorage()
}

// Open only a regular file. O_NOFOLLOW plus the identity comparison also covers
// platforms where O_NOFOLLOW is unavailable. The deployment owns this directory.
export async function openRegular(filename: string) {
  let handle
  try {
    const before = await lstat(filename)
    if (!before.isFile() || before.isSymbolicLink()) throw invalidStorage()
    handle = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    const after = await handle.stat()
    if (!after.isFile() || before.dev !== after.dev || before.ino !== after.ino) throw invalidStorage()
    return { handle, info: after }
  } catch (error) { await handle?.close(); throw error }
}

export function validateDownload(request: DownloadRequest) {
  validateTarget(request)
  validateVersion(request.version)
  if (typeof request.sha256 !== 'string' || !HASH.test(request.sha256)) throw invalid()
}

const entryKeys = new Set<string>([
  'version', 'platform', 'arch', 'kind', 'name', 'size', 'sha256', 'published_at', 'notes', 'file',
] satisfies (keyof ManifestEntry)[])

function hasEntryFields(value: unknown): value is ManifestEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const fields: [string, unknown][] = Object.entries(value)
  return fields.length === entryKeys.size && fields.every(([key, field]) => entryKeys.has(key) && typeof field === 'string')
}

function validateEntry(value: unknown) {
  if (!hasEntryFields(value)) throw invalidStorage()
  validateTarget(value)
  validateVersion(value.version)
  validateNotes(value.notes)
  if (!/^[1-9][0-9]{0,9}$/.test(value.size)
    || Number(value.size) > MAX_RELEASE_BYTES || !HASH.test(value.sha256)
    || (value.name !== releaseName(value) && value.name !== legacyReleaseName(value)) || value.file !== artifactName(value)
    || !Number.isFinite(Date.parse(value.published_at))
    || new Date(value.published_at).toISOString() !== value.published_at) throw invalidStorage()
  return value
}

function decodeManifest(value: unknown): Manifest {
  if (!value || typeof value !== 'object' || !('schema' in value) || value.schema !== 1 ||
    !('releases' in value) || !Array.isArray(value.releases) || value.releases.length > 5) throw invalidStorage()
  const releases = value.releases.map(validateEntry)
  if (new Set(releases.map(targetKey)).size !== releases.length) throw invalidStorage()
  return { schema: 1, releases }
}

// The encoded JSON can exceed the read limit even if each unescaped note fits.
export function encodeManifest(releases: ManifestEntry[]) {
  const bytes = Buffer.from(JSON.stringify({ schema: 1, releases }, null, 2) + '\n')
  if (bytes.length > MAX_MANIFEST_BYTES) {
    throw new ApplicationError(grpc.status.RESOURCE_EXHAUSTED, 'Application release manifest exceeds 64 KiB')
  }
  return bytes
}

export async function readManifest(directory: string, { allowMissing = false } = {}): Promise<Manifest> {
  let handle
  try {
    await verifyDirectory(directory)
    let opened
    try { opened = await openRegular(path.join(directory, 'manifest.json')) }
    catch (error) { if (allowMissing && isMissing(error)) return { schema: 1, releases: [] }; throw error }
    handle = opened.handle
    if (opened.info.size > MAX_MANIFEST_BYTES) throw invalidStorage()
    // The bounded read also handles an unexpectedly growing manifest.
    const bytes = Buffer.alloc(MAX_MANIFEST_BYTES + 1)
    let received = 0
    while (received < bytes.length) {
      const { bytesRead } = await handle.read(bytes, received, bytes.length - received, received)
      if (!bytesRead) break
      received += bytesRead
    }
    if (received > MAX_MANIFEST_BYTES) throw invalidStorage()
    return decodeManifest(JSON.parse(bytes.subarray(0, received).toString('utf8')))
  } catch (error) {
    if (isMissing(error)) throw missing()
    throw invalidStorage()
  } finally { await handle?.close() }
}
