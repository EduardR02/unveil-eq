import { lstat, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'

function legacyName(file: string) {
  const worker = /^(fit\.worker|track\.worker|eq\.worker|live-ring\.worklet)-[a-z0-9]{8}\.js$/.exec(file)
  if (worker) return `${worker[1]}.js`
  const catalog = /^autoeq\.[a-f0-9]{8}\.(txt|bin)$/.exec(file)
  if (catalog) return `autoeq.${catalog[1]}`
  throw new Error(`Unexpected lazy asset: ${file}`)
}

// Restore .cloud and its trusted .wrangler/unveil-assets.json together on clean builders.
// Never discover files by scanning the old output, or publish the manifest itself.
export async function publishCloud(stage: string, outdir: string, manifest: string, files: string[]) {
  const history = Bun.file(manifest)
  const previous: Record<string, string> = await history.exists() ? await history.json() : {}
  const next: Record<string, string> = {}
  const current = new Map<string, string>()
  for (const file of files) {
    current.set(legacyName(file), file)
    next[file] = Bun.SHA256.hash(await Bun.file(join(stage, file)).bytes(), 'hex')
    if (file in previous && previous[file] !== next[file]) throw new Error(`Asset hash collision: ${file}`)
  }

  // Pre-hash tabs still use these exact paths. Only hashed targets are immutable.
  const redirects = Array.from(current, ([alias, file]) => `/${alias} /${file} 302`)
  await Bun.write(join(stage, '_redirects'), redirects.join('\n') + '\n')

  // Current files are recorded first. Keep one different version per role even
  // when verification and Wrangler build the same release several times.
  for (const [file, hash] of Object.entries(previous)) {
    const role = legacyName(file)
    if (file in next || !current.delete(role)) continue
    const path = join(outdir, file)
    if (!(await lstat(path)).isFile()) throw new Error(`Expected regular asset: ${file}`)
    const bytes = await Bun.file(path).bytes()
    if (Bun.SHA256.hash(bytes, 'hex') !== hash) throw new Error(`Modified release asset: ${file}`)
    await Bun.write(join(stage, file), bytes)
    next[file] = hash
  }

  await rm(outdir, { recursive: true, force: true })
  await rename(stage, outdir)
  await Bun.write(manifest, JSON.stringify(next, null, 2))
}
