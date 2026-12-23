import { randomUUID } from 'node:crypto'
import { link, mkdir, open, rename, unlink, type FileHandle } from 'node:fs/promises'
import path from 'node:path'
import grpc from '@grpc/grpc-js'
import { ApplicationError } from '../../core/errors.mts'
import { verifyDirectory, type ManifestEntry } from './manifest.mts'
import { inspectArtifact } from './releaseContent.mts'

const alreadyExists = (error: unknown) =>
  error instanceof Error && 'code' in error && error.code === 'EEXIST'

export async function withPublicationLock<T>(root: string, publish: () => Promise<T>) {
  await mkdir(root, { recursive: true, mode: 0o755 })
  await verifyDirectory(root)
  const filename = path.join(root, '.publish.lock')
  const lock = await open(filename, 'wx', 0o600).catch((error: unknown) => {
    if (!alreadyExists(error)) throw error
    throw new ApplicationError(grpc.status.FAILED_PRECONDITION, 'Another release publication is in progress; inspect the publication lock')
  })
  try { return await publish() }
  finally {
    try { await lock.close() }
    finally { await unlink(filename) }
  }
}

// Only remove paths created by this attempt. Close the handle before linking or renaming on Windows.
export async function withStagedFile<T, R>(root: string, write: (handle: FileHandle) => Promise<T>,
  publish: (filename: string, result: T) => Promise<R>) {
  const filename = path.join(root, `.${randomUUID()}.tmp`)
  const handle = await open(filename, 'wx', 0o644)
  try {
    let result: T
    try {
      result = await write(handle)
      await handle.sync()
    } finally { await handle.close() }
    return await publish(filename, result)
  } finally {
    await unlink(filename).catch((error: unknown) => {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
    })
  }
}

export async function verifyArtifact(filename: string, entry: ManifestEntry) {
  const actual = await inspectArtifact(filename)
  if (actual.sha256 !== entry.sha256 || actual.size !== entry.size) {
    throw new ApplicationError(grpc.status.FAILED_PRECONDITION, 'Existing application artifact failed verification')
  }
}

export async function commitPublication(root: string, staged: string, entry: ManifestEntry, manifest: Buffer) {
  const artifact = path.join(root, entry.file)
  // An interrupted publisher may have linked this immutable artifact before switching the manifest.
  try { await link(staged, artifact) }
  catch (error) {
    if (!alreadyExists(error)) throw error
    await verifyArtifact(artifact, entry)
  }
  await withStagedFile(root, handle => handle.writeFile(manifest),
    filename => rename(filename, path.join(root, 'manifest.json')))
}
