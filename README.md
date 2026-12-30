# Unveil EQ

[Try Unveil EQ](https://unveileq.com/) · [Listening playlist](https://www.youtube.com/playlist?list=PLeL_TpPY9tg8)

You can tune your headphones by ear in about 15 minutes, even if you’ve never used an equalizer.

During the tone sweep, hold **Space** or **Mark spot** through a sudden jump or dip in volume. Choose **Pink noise** to hear a 1/6-octave band of noise around the cursor frequency instead of a single tone. You can also drag across the graph to listen at your own pace. Unveil EQ works out the corrections for you. Then put on a song you know and slide between two versions until the balance sounds right.

![Unveil EQ in a desktop browser](screenshot.png)

Use your own music files, or share a tab in desktop Chrome or Edge to listen to a song from [the playlist](https://www.youtube.com/playlist?list=PLeL_TpPY9tg8) or another site. You can loop the last few seconds of tab audio. The loop stays available if you close the music tab.

In **Balance**, you can switch songs on the same slider before saving one choice for the round. Balance combines your choices across rounds to find the sound you prefer.

Without a starting EQ, music plays your sweep corrections exactly as you set them. With one, they start smaller because the starting EQ already corrects part of the same response. Choose **Full · 100%** in Balance to keep the original amounts. If a correction sounds unnatural in music, turn it down in **Fine tune → Review sweep marks**.

In **Compare**, try **Without sweep** against **Your tuning** to hear what the sweep changed.

If your headphones have a **PEQdB Diamond** correction, choose it in either A or B to hear it without Sweep, Balance, manual filters or an imported EQ. You don’t need to change your starting sound.

You can also compare with your previous EQ and export a parametric EQ preset in Equalizer APO format. In a blind test, **Next trial** reshuffles the profiles without stopping playback. Listen to each option on the same passage before voting.

To match loudness by ear, open **Listening options → Manual**. Switch between A and B on the same passage and adjust the slider until they sound equally loud. In **Compare**, do this in **Listen** before starting a blind test. The adjustment affects playback only, not your exported EQ.

In **Fine tune**, drag across the graph to hear a range on its own. Choose **Adjust** to compare more or less of that range in the full mix.

If you already know the filter you want, open **Manual filters** below the graph. Enter the frequency, gain and Q, or drag a numbered point while you listen. These filters stay separate from your listening choices and can extend above the upper EQ limit. The export lists them under `# Manual filters` and calculates one preamp for the full preset.

In **Export → EQ & file settings → Export mode**, choose **Balanced** (up to 20 filters, the default), **Compact** (up to 15) or **Super Compact** (up to 10) to match your equalizer’s slots. For a different limit, choose **Custom** (1 to 64).

**Precision** chooses the number of filters automatically, without a fixed limit. These modes fit correction and preference together in the full preset. Choose **Separate layers** to edit correction and preference independently in the same EQ file.

Active manual filters keep their exact settings and count toward the limit. The preamp doesn’t count. If there’s no room, disable some manual filters in **Fine tune** or switch to **Precision**.

Changing export mode affects the file and its preview, not your tuning.

## Run locally

With [Bun](https://bun.sh/) installed:

```sh
bun install --frozen-lockfile
bun run dev
```

Open [localhost:5173](http://127.0.0.1:5173/).

`bun test` runs the tests. `bun run build` type-checks and writes a static site to `dist/`. Local and static builds have no analytics or research submissions. The hosted version has separate controls for both under **Settings → Privacy and sharing**. Audio processing stays in your browser.

To update the list of headphones, run `bun run headphones`. It adds new models and measurements from AutoEq and the names in `scripts/models.txt`, then lists popular headphones that are still missing. It never removes a name, and stops before changing a measurement that’s already in use.

Site statistics count coarse visits (by day, country, device type and referring domain), feature actions (such as playing a sweep, using pink noise, copying a preset or starting a download) and technical error counts. Counts are batched periodically, and your browser remembers the last day you used each feature so repeat visits and actions can be counted separately. These statistics don’t include your EQ. You can turn them off independently of sharing a tuning for research.

## Credits

[MIT](LICENSE) covers the project code. Headphone data comes from [AutoEq](public/autoeq-license.txt). The optional [PEQdB Diamond](https://peqdb.com/studio/) reference is credited separately. Third-party assets retain their respective terms.
