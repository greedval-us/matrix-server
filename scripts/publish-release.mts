import { parseArgs } from 'node:util'
import { publishRelease } from '../node/modules/releases/publish.mts'

try {
  const text = { type: 'string' } as const
  const { values } = parseArgs({ options: {
    file: text, directory: text, version: text, platform: text, arch: text, kind: text, notes: text,
  } })
  const release = await publishRelease({
    directory: values.directory ?? process.env.MATRIX_RELEASES_DIR ?? 'data/releases',
    file: values.file ?? '', version: values.version ?? '', platform: values.platform ?? '',
    arch: values.arch ?? '', kind: values.kind ?? '', notes: values.notes ?? '',
  })
  console.log(JSON.stringify(release, null, 2))
} catch (error) {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined
  console.error(code === 'ERR_PARSE_ARGS_UNKNOWN_OPTION' || code === 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE'
    ? 'Usage: npm run release:publish -- --file <application> --version <x.y.z> --platform <win32|linux> --arch <x64|arm64|ia32> --kind <portable|appimage> [--directory <path>] [--notes <text>]'
    : error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
