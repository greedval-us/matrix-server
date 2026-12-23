import { readFileSync } from 'node:fs'

export function positiveInteger(environment: NodeJS.ProcessEnv, name: string, fallback: number | string,
  maximum: number, format: 'decimal' | 'canonical' = 'decimal') {
  const input = String(environment[name] ?? fallback)
  const value = Number(input)
  const digits = format === 'canonical' ? /^[1-9][0-9]*$/ : /^\d+$/
  if (!digits.test(input) || !Number.isSafeInteger(value) || value <= 0 || value > maximum) throw new Error(`Invalid ${name}`)
  return value
}

export function readSecret(environment: NodeJS.ProcessEnv, name: string, kind: 'key' | 'password') {
  const value = environment[name]
  const file = environment[`${name}_FILE`]
  if (!file) return kind === 'key' ? (value ?? '').trim() : value
  // An empty database password is an explicit value. Empty API variables can defer to a file.
  if (kind === 'password' ? value !== undefined : Boolean(value)) {
    throw new Error(`Do not configure both ${name} and ${name}_FILE`)
  }
  try {
    const text = readFileSync(file, 'utf8')
    return kind === 'key' ? text.trim() : text.replace(/\r?\n$/, '')
  } catch { throw new Error(`Cannot read ${name}_FILE`) }
}
