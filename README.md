# Unveil EQ

[Try Unveil EQ](https://unveil-eq.lightconelabs.workers.dev/) · [Listening playlist](https://www.youtube.com/playlist?list=PLeL_TpPY9tg8)

You can tune your headphones by ear in about 15 minutes, even if you’ve never used an equalizer.

During the tone sweep, hold **Space** or **Mark spot** through a sudden jump or dip in volume. Choose **Pink noise** to hear a narrow band of noise around the cursor frequency instead of a single tone. You can also drag across the graph to listen at your own pace. Unveil EQ works out the corrections for you. Then put on a song you know and slide between two versions until the balance sounds right.

![Unveil EQ in a desktop browser](screenshot.png)

Use your own music files, or share a tab in desktop Chrome or Edge to listen to a song from [the playlist](https://www.youtube.com/playlist?list=PLeL_TpPY9tg8) or another site. You can loop the last few seconds of tab audio. The loop stays available if you close the music tab.

Sweep plays your full corrections. On music, new sessions start with smaller adjustments because a sweep alone can’t distinguish your ears’ natural response from the headphones’ sound. Choose **Full · 100%** in Balance to skip the estimate, or set individual strengths in **Fine tune → Review sweep marks**. Those settings carry through to export and stay separate from your musical preferences.

Compare the result with your previous EQ and export a parametric EQ preset in Equalizer APO format. To hear what the sweep changed, choose **Without sweep** and **Your tuning** in **Compare**. In a blind test, **Next trial** reshuffles the profiles without stopping playback. Listen to each option on the same passage before voting.

To match loudness by ear, open **Listening options → Manual**. Switch between A and B on the same passage and adjust the slider until they sound equally loud. In **Compare**, do this in **Listen** before starting a blind test. The adjustment affects playback only, not your exported EQ.

In **Fine tune**, drag across the graph to hear a range on its own. Choose **Adjust** to compare more or less of that range in the full mix.

If you already know the filter you want, open **Manual filters** below the graph. Enter the frequency, gain and Q, or drag a numbered point while you listen. These filters stay separate from your listening choices and can extend above the upper EQ limit. The export lists them under `# Manual filters` and calculates one preamp for the full preset.

In **Export → EQ & file settings → Export mode**, choose **Balanced** (up to 20 filters, the default), **Compact** (up to 15) or **Super Compact** (up to 10) to match your equalizer’s slots. For a different limit, choose **Custom**, set **Max filters** to a number from 1 to 64 and press Enter or leave the field. A simple EQ may need fewer filters.

**Precision** chooses the number of filters automatically, without a fixed limit. These modes fit correction and preference together in the full preset. Choose **Separate layers** to edit correction and preference independently in the same EQ file.

Active manual filters keep their exact settings and count toward the limit. The preamp doesn’t count. If there’s no room, disable some manual filters in **Fine tune** or switch to **Precision**.

Changing export mode affects the file and its preview, not your tuning. In **Export → Difference**, **Peak** shows the largest error in dB and where it occurs.

## Run locally

With [Bun](https://bun.sh/) installed:

```sh
bun install --frozen-lockfile
bun run dev
```

Open [localhost:5173](http://127.0.0.1:5173/).

`bun test` runs the tests. `bun run build` type-checks and writes a static site to `dist/`. Local and static builds have no analytics or research submissions. The hosted version has separate controls for both under **Settings → Privacy and sharing**. Audio processing stays in your browser.

Site statistics count coarse visits (by day, country, device type and referring domain), feature actions (such as playing a sweep, using pink noise, copying a preset or starting a download) and technical error counts. Counts are batched periodically, and your browser remembers the last day you used each feature so repeat visits and actions can be counted separately. These statistics don’t include your EQ. You can turn them off independently of sharing a tuning for research.

## Credits

[MIT](LICENSE) covers the project code. Headphone data comes from [AutoEq](public/autoeq-license.txt). The optional [PEQdB Diamond](https://peqdb.com/studio/) reference is credited separately. Third-party assets retain their respective terms.
