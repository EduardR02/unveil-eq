import { expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { publishCloud } from '../scripts/cloudAssets'

async function releaseFixture() {
  const root = await mkdtemp(join(tmpdir(), 'unveil-assets-'))
  const stage = join(root, 'stage'), out = join(root, 'out'), manifest = join(root, 'assets.json')
  const read = (file: string) => Bun.file(join(out, file)).text()
  async function release(files: string[]) {
    await mkdir(stage)
    for (const file of files) await Bun.write(join(stage, file), `contents of ${file}`)
    await publishCloud(stage, out, manifest, files)
  }
  return { release, read, out, manifest, cleanup: () => rm(root, { recursive: true, force: true }) }
}

const original = ['fit.worker-e3ranke7.js', 'track.worker-qmcfwaf5.js', 'live-ring.worklet-gsbgnx98.js', 'autoeq.2e845878.txt', 'autoeq.50450dcc.bin']

test('open tabs can load each lazy asset after a rebuild, without republishing unrelated files', async () => {
  const { release, read, out, cleanup } = await releaseFixture()
  try {
    await release(original)
    await Bun.write(join(out, 'fit.worker-deadbeef.js'), 'untrusted')
    await Bun.write(join(out, 'private.txt'), 'private')
    const changed = ['fit.worker-01234567.js', 'track.worker-abcdefgh.js', 'live-ring.worklet-99999999.js', 'autoeq.11111111.txt', 'autoeq.22222222.bin']
    await release(changed)
    await release(changed)
    expect((await readdir(out)).sort()).toEqual([...original, ...changed, '_redirects'].sort())
    for (const file of original) expect(await read(file)).toBe(`contents of ${file}`)
    const aliases = ['fit.worker.js', 'track.worker.js', 'live-ring.worklet.js', 'autoeq.txt', 'autoeq.bin']
    expect((await read('_redirects')).trim().split('\n')).toEqual(aliases.map((name, i) => `/${name} /${changed[i]} 302`))
    const newest = 'fit.worker-00000000.js'
    await release([newest, ...changed.slice(1)])
    expect((await readdir(out)).sort()).toEqual([...original.slice(1), ...changed, newest, '_redirects'].sort())
  } finally { await cleanup() }
})

test('a tampered worker cannot be carried into the next release', async () => {
  const { release, read, out, cleanup } = await releaseFixture()
  try {
    await release(original)
    await Bun.write(join(out, original[0]), 'tampered')
    await expect(release(['fit.worker-00000000.js'])).rejects.toThrow('Modified release asset')
    expect(await read(original[1])).toBe(`contents of ${original[1]}`)
  } finally { await cleanup() }
})

test('manifest paths cannot select arbitrary files', async () => {
  const { release, manifest, cleanup } = await releaseFixture()
  try {
    await Bun.write(manifest, JSON.stringify({ '../fit.worker-00000000.js': 'bad' }))
    await expect(release(original)).rejects.toThrow('Unexpected lazy asset')
  } finally { await cleanup() }
})
