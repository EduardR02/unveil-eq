# Unveil EQ

[Try Unveil EQ](https://unveil-eq.lightconelabs.workers.dev/) · [Listening playlist](https://www.youtube.com/playlist?list=PLeL_TpPY9tg8)

You can tune your headphones by ear in about 15 minutes, even if you’ve never used an equalizer.

During the tone sweep, hold **Space** or **Mark spot** through a sudden jump or dip in volume. You can also drag across the graph to listen at your own pace. Unveil EQ works out the corrections for you. Then put on a song you know and slide between two versions until the balance sounds right.

![Unveil EQ in a desktop browser](screenshot.png)

You can play local files or share audio from a browser tab in desktop Chrome or Edge. Unveil EQ keeps the sweep corrections separate from your music preferences, so you can fine-tune the balance without redoing the sweep. Compare the result with your previous EQ and export a parametric EQ preset in Equalizer APO format.

In **Fine tune**, drag across the graph to hear a range on its own. Choose **Adjust** to compare more or less of that range in the full mix.

If you already know the filter you want, open **Manual filters** below the graph. Enter the frequency, gain and Q, or drag a numbered point while you listen. These filters stay separate from your listening choices and can extend above the upper EQ limit. The export lists them under `# Manual filters` and calculates one preamp for the full preset.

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
