import type { ModuleContext } from '../context.mts'
import { sendStream } from '../../core/streams.mts'
import { ReleaseStore } from './store.mts'

export const releasesModule = {
  id: 'releases',
  register({ server, settings, loadService, rpc }: ModuleContext) {
    const store = new ReleaseStore(settings.releasesDirectory)
    server.addService(loadService('releases.proto', 'matrix.releases.v1.Releases'), {
      getLatest: rpc.unary('releases', 'GetLatest', ({ request }) => store.latest(request)),
      download: rpc.stream('releases', 'Download', call => sendStream(call, options => store.download(call.request, options))),
    })
  },
}
