# Unveil EQ

[Try Unveil EQ](https://unveil-eq.lightconelabs.workers.dev/) · [Listening playlist](https://www.youtube.com/playlist?list=PLeL_TpPY9tg8)

Build a parametric EQ for your headphones by ear. Mark notes that stand out during a quiet tone sweep, then move a slider between two versions of the same song. You can listen to local files or share audio from a browser tab in desktop Chrome or Edge.

![Unveil EQ in a desktop browser](screenshot.png)

The sweep corrections and your music preferences stay separate. Fine-tune a frequency range, compare the result with your previous EQ, and export an Equalizer APO preset.

## Run locally

With [Bun](https://bun.sh/) installed:

```sh
bun install --frozen-lockfile
bun run dev
```

Open [localhost:5173](http://127.0.0.1:5173/). The first build downloads and verifies two public-domain sample recordings (about 16 MB) and caches them in `.samples/`. The repository contains no recordings.

`bun test` runs the tests. `bun run build` type-checks and writes a static site to `dist/`. Local and static builds have no analytics or research submissions. The hosted version has separate controls for both under **Settings → Privacy and sharing**. Audio processing stays in your browser.

## Credits

[MIT](LICENSE) covers the project code. Headphone data comes from [AutoEq](public/autoeq-license.txt). The optional [PEQdB Diamond](https://peqdb.com/studio/) reference is credited separately. [Recording credits](src/tracks.ts) and third-party assets retain their respective terms.
