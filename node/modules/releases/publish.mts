import path from 'node:path'
import grpc from '@grpc/grpc-js'
import { ApplicationError } from '../../core/errors.mts'
import {
  artifactName, encodeManifest, publicRelease, readManifest, releaseError, releaseName,
  targetKey, validateNotes, validateTarget, validateVersion,
} from './manifest.mts'
import { commitPublication, verifyArtifact, withPublicationLock, withStagedFile } from './publicationFiles.mts'
import { inspectArtifact } from './releaseContent.mts'

interface Publication {
  version: string
  platform: string
  arch: string
  kind: string
  notes: string
}

type PublishOptions = Omit<Publication, 'notes'> & { directory: string; file: string; notes?: string }

function compareVersions(a: string, b: string) {
  const left = a.split('.').map(Number), right = b.split('.').map(Number)
  for (const [index, part] of left.entries()) {
    const difference = part - (right[index] ?? 0)
    if (difference) return difference
  }
  return 0
}

async function publishLocked(root: string, file: string, publication: Publication) {
  const { version } = publication
  const { releases } = await readManifest(root, { allowMissing: true })
  const key = targetKey(publication)
  const previous = releases.find(candidate => targetKey(candidate) === key)
  if (previous && compareVersions(version, previous.version) < 0) {
    throw new ApplicationError(grpc.status.FAILED_PRECONDITION, 'A newer application version is already published')
  }

  return withStagedFile(root, handle => inspectArtifact(path.resolve(file), handle), async (staged, content) => {
    if (previous?.version === version) {
      if (previous.sha256 !== content.sha256) {
        throw new ApplicationError(grpc.status.ALREADY_EXISTS, 'An application version cannot be replaced with different bytes')
      }
      await verifyArtifact(path.join(root, previous.file), previous)
      return publicRelease(previous)
    }
    const release = { ...publication, name: releaseName(publication), ...content, published_at: new Date().toISOString() }
    const entry = { ...release, file: artifactName(release) }
    const manifest = encodeManifest([...releases.filter(candidate => targetKey(candidate) !== key), entry])
    await commitPublication(root, staged, entry, manifest)
    return release
  })
}

export async function publishRelease({ directory, file, version, platform, arch, kind, notes = '' }: PublishOptions) {
  const target = validateTarget({ platform, arch, kind })
  validateVersion(version)
  validateNotes(notes)
  if (typeof directory !== 'string' || !directory || typeof file !== 'string' || !file) {
    throw new ApplicationError(grpc.status.INVALID_ARGUMENT, 'Release source and directory are required')
  }
  const root = path.resolve(directory)
  try {
    return await withPublicationLock(root, () => publishLocked(root, file, { ...target, version, notes }))
  } catch (error) { throw releaseError(error) }
}
