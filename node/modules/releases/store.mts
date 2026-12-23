import { releaseChunks } from './releaseContent.mts'
import type { ReleaseTarget__Output as Target } from '../../../.cache/proto/matrix/releases/v1/ReleaseTarget.ts'
import type { DownloadRequest__Output as DownloadRequest } from '../../../.cache/proto/matrix/releases/v1/DownloadRequest.ts'
import { createHash } from 'node:crypto'
import path from 'node:path'
import {
  type ManifestEntry, invalidStorage, missing, openRegular, publicRelease,
  readManifest, releaseError, targetKey, validateDownload, validateTarget, verifyDirectory,
} from './manifest.mts'

export {
  MAX_RELEASE_BYTES, RELEASE_CHUNK_BYTES, artifactName, openRegular, publicRelease, readManifest,
  releaseError, releaseName, targetKey, validateNotes, validateTarget, validateVersion, verifyDirectory,
} from './manifest.mts'

export class ReleaseStore {
  private readonly directory: string

  constructor(directory: string) { this.directory = path.resolve(directory) }

  async find(target: Target) {
    validateTarget(target)
    const manifest = await readManifest(this.directory)
    const release = manifest.releases.find(candidate => targetKey(candidate) === targetKey(target))
    if (!release) throw missing()
    return release
  }

  async openArtifact(release: ManifestEntry) {
    let opened
    try {
      await verifyDirectory(this.directory)
      opened = await openRegular(path.join(this.directory, release.file))
      if (opened.info.size !== Number(release.size)) throw invalidStorage()
      return opened.handle
    } catch (error) { await opened?.handle.close(); throw releaseError(error) }
  }

  async latest(target: Target) {
    const release = await this.find(target)
    const handle = await this.openArtifact(release)
    await handle.close()
    return publicRelease(release)
  }

  async *download(request: DownloadRequest, { signal }: { signal?: AbortSignal } = {}) {
    validateDownload(request)
    if (signal?.aborted) return
    const release = await this.find(request)
    if (release.version !== request.version || release.sha256 !== request.sha256) throw missing()
    const handle = await this.openArtifact(release)
    try {
      if (signal?.aborted) return
      yield { release: publicRelease(release) }
      let received = 0
      const hash = createHash('sha256')
      for await (const data of releaseChunks(handle, signal)) {
        if (signal?.aborted) return
        received += data.length
        if (received > Number(release.size)) throw invalidStorage()
        hash.update(data)
        yield { data }
      }
      if (signal?.aborted) return
      if (received !== Number(release.size) || hash.digest('hex') !== release.sha256) throw invalidStorage()
    } catch (error) { throw releaseError(error) }
    finally { await handle.close() }
  }
}
