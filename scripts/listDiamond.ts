// Every model's Diamond EQ, small enough for the graphs in the list of published EQs. `bun run headphones` runs it after
// updating the models. Run it again after a change to src/diamond.ts, src/diamond-reference.ts or src/fixtures.json.
import { join } from 'node:path'
import { models } from '../src/baseline'
import { diamond } from '../src/diamond'
import { packDiamond } from '../src/sharedEQ'

const root = join(import.meta.dir, '..'), web = fetch
globalThis.fetch = Object.assign((input: Parameters<typeof fetch>[0], init?: RequestInit) =>
  input === './autoeq.txt' ? Promise.resolve(new Response(Bun.file(join(root, 'public/autoeq.txt')))) : web(input, init), web)

async function line(name: string, tries = 4): Promise<string> {
  try {
    const curve = await diamond(name)
    return curve ? packDiamond(curve) : ''
  } catch (error) {
    if (!tries) throw new Error(`No measurement of ${name}`, { cause: error })
    await Bun.sleep(3000)
    return line(name, tries - 1)
  }
}
const names = await models(), lines = new Array<string>(names.length)
let next = 0
await Promise.all(Array.from({ length: 24 }, async () => { while (next < names.length) { const row = next++; lines[row] = await line(names[row]) } }))
await Bun.write(join(root, 'worker/diamond.txt'), lines.join('\n'))
console.log(`${lines.filter(Boolean).length} of ${lines.length} headphones have a Diamond EQ for the list.`)
