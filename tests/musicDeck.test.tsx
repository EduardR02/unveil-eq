import { expect, test } from 'bun:test'
import { act, type ComponentProps, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Recording } from '../src/audio'
import type * as MusicDeck from '../src/MusicDeck'
import { idCurve, player } from '../src/session'
import type { MusicPrompt } from '../src/SongChoice'

class Tab {
  label = 'Synthetic tab'
  onended: (() => void) | null = null
  stopped = false
  stop() { this.stopped = true }
}
class Stream {
  active = true
  constructor(readonly tracks: Tab[]) {}
  getVideoTracks() { return [] }
  getAudioTracks() { return this.tracks }
  getTracks() { return this.tracks }
}

// Mount the hook (not the view) so the same deck owns the playlist, live
// recorder and in-flight selections. Use the real track worker on synthetic PCM.
test('a playable preview replaces only the intended tab, even after sharing ends', async () => {
  // A static import would share the page's persistent playlist with other tests.
  const page = new URL('../src/MusicDeck.tsx?handoff', import.meta.url)
  const { useDeck }: typeof MusicDeck = await import(page.href)
  const previous: (() => void)[] = []
  function install(target: object, values: object) {
    for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(values))) {
      const old = Object.getOwnPropertyDescriptor(target, key)
      previous.push(() => old ? Object.defineProperty(target, key, old) : Reflect.deleteProperty(target, key))
      Object.defineProperty(target, key, descriptor)
    }
  }
  let picker = Promise.withResolvers<Stream>(), reply = Promise.withResolvers<Response>()
  const document = new EventTarget()
  let source: Stream | Recording | null = null
  const played: number[] = []
  const center = { curve: idCurve }, match = { mode: 'off' as const, center, a: center, b: center }
  let deck!: {
    panel: ReactElement; live: boolean; playing: boolean; ready: boolean; hasSource: boolean
    openGuide(): void; toggle(): void; start(): Promise<void>
  }
  function Probe() {
    deck = useDeck(true, false, 'Balance', idCurve, idCurve, match)
    return null
  }
  const choices = () => deck.panel.props as ComponentProps<typeof MusicPrompt>
  const signal = new AbortController().signal
  const song = { id: 12, title: 'Synthetic preview', artist: 'Fixture', preview: 'fixture:preview', url: 'fixture:song' }
  try {
    install(globalThis, {
      document, window: Object.assign(new EventTarget(), { document, HTMLIFrameElement: class {} }),
      IS_REACT_ACT_ENVIRONMENT: true,
      navigator: { userAgent: 'Chrome/143.0', mediaDevices: { getDisplayMedia: () => picker.promise } },
      MediaStream: Stream, fetch: () => reply.promise,
      Worker: class extends Worker { constructor() { super(new URL('../src/track.worker.ts', import.meta.url)) } },
    })
    install(player, {
      async unlock() {},
      async decodeAudioData(bytes: ArrayBuffer) {
        const sample = new Uint8Array(bytes)[0]
        if (!sample) throw Error('Invalid audio')
        return { sampleRate: 8000, numberOfChannels: 1, getChannelData: () => new Float32Array(8000).fill(sample / 64) }
      },
      attachLiveBuffer() { return { setRecording() {} } },
      get playingLive() { return source instanceof Stream }, get playingMusic() { return source !== null },
      playLive(stream: Stream) { source = stream },
      play(buffer: Recording) { source = buffer; played.push(buffer.getChannelData(0)[0] * 64) },
      stop() { source = null },
    })
    const root = createRoot(Object.assign(new EventTarget(), { nodeType: 11, ownerDocument: document }) as unknown as DocumentFragment)
    previous.push(() => { act(() => root.unmount()) })
    await act(() => root.render(<Probe />))
    await act(() => choices().add([new File([Uint8Array.of(1)], 'Previous.wav')]))
    const controls = renderToStaticMarkup(deck.panel)
    expect(controls).toContain('Capture tab')
    expect(controls).toContain('Search songs')
    await act(deck.openGuide)
    const tab = new Tab()
    picker.resolve(new Stream([tab]))
    await act(async () => { await choices().captureTab() })
    await act(deck.openGuide)
    reply.resolve(new Response(Uint8Array.of(0)))
    await expect(choices().addPreview(song, signal)).rejects.toThrow('Invalid audio')
    expect(deck.live && deck.playing).toBe(true)
    expect(tab.stopped).toBe(false)

    reply = Promise.withResolvers<Response>()
    const cancel = new AbortController()
    const cancelled = choices().addPreview(song, cancel.signal)
    cancel.abort()
    reply.resolve(new Response(Uint8Array.of(2)))
    await cancelled
    expect(tab.stopped).toBe(false)
    expect(deck.live && deck.playing).toBe(true)

    reply = Promise.withResolvers<Response>()
    const loading = choices().addPreview(song, signal)
    await act(deck.toggle)
    reply.resolve(new Response(Uint8Array.of(12)))
    await act(async () => { await loading })
    expect(tab.stopped).toBe(true)
    expect(tab.onended).toBeNull()
    expect(deck.live || deck.playing).toBe(false)
    expect(deck.ready).toBe(true)
    expect(played).toEqual([])
    await act(async () => { await deck.start() })
    expect(played).toEqual([12])

    await act(deck.openGuide)
    const ended = new Tab()
    picker = Promise.withResolvers<Stream>()
    picker.resolve(new Stream([ended]))
    await act(async () => { await choices().captureTab() })
    await act(() => ended.onended!())
    expect(choices().ended).toBe(true)
    expect(deck.hasSource).toBe(false)
    picker = Promise.withResolvers<Stream>()
    const late = new Tab(), pending = choices().captureTab()
    await act(async () => { await choices().addPreview(song, signal) })
    picker.resolve(new Stream([late]))
    await act(async () => { await pending })
    expect(late.stopped).toBe(true)
    expect(deck.live).toBe(false)
    expect(deck.playing).toBe(true)
    expect(played).toEqual([12, 12])

    await act(deck.openGuide)
    const live = new Tab()
    picker = Promise.withResolvers<Stream>()
    picker.resolve(new Stream([live]))
    await act(async () => { await choices().captureTab() })
    await act(deck.openGuide)
    await act(async () => { await choices().addPreview(song, signal) })
    expect(live.stopped).toBe(true)
    expect(deck.live).toBe(false)
    expect(played).toEqual([12, 12, 12])
  } finally {
    for (const restore of previous.reverse()) restore()
  }
})
