import { useState, type ReactNode, type Ref } from 'react'
import { exportModes, type ExportFit } from './peq'
import { Icon } from './ui'

const devices = ['Windows', 'Mac', 'Linux', 'Android', 'iPhone'] as const
type Device = typeof devices[number]
function thisDevice(): Device {
  const { userAgent, maxTouchPoints } = navigator
  if (/Android/.test(userAgent)) return 'Android'
  if (/iPhone|iPad/.test(userAgent) || /Mac/.test(userAgent) && maxTouchPoints > 1) return 'iPhone'
  return /Mac/.test(userAgent) ? 'Mac' : /Linux|X11/.test(userAgent) ? 'Linux' : 'Windows'
}

const Away = ({ href, children }: { href: string; children: ReactNode }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>
const apo = <>Install <Away href="https://sourceforge.net/projects/equalizerapo/">Equalizer APO</Away>. Select your headphones during setup and restart if prompted.</>
const byHand = <>
  <li>Use <strong>Copy text</strong> above or copy the contents of the downloaded file.</li>
  <li>Back up <code>C:\Program Files\EqualizerAPO\config\config.txt</code>. Open the original in Notepad, replace its contents with the copied text and save. Restore your backup to undo.</li>
</>

/** How to apply the exported file, for the device someone is on and the others. */
export function UseFile({ graphic, count, setMode, ref }: {
  graphic: boolean // the file has a GraphicEQ section, which only Equalizer APO reads together with the filters
  count?: number // filters in the file, once it's ready
  setMode: (mode: ExportFit['mode']) => void; ref: Ref<HTMLElement>
}) {
  const [device, setDevice] = useState(thisDevice)
  function atMost(app: string, mode: 'compact' | 'superCompact') {
    const { label, limit } = exportModes[mode]
    return <>{app} reads up to {limit} filters. {count !== undefined && (count <= limit ? <>Your file has {count}.</>
      : <button type="button" onClick={() => setMode(mode)}>Use {label}</button>)}</>
  }
  const steps: Record<Device, ReactNode> = {
    Windows: graphic ? <ol><li>{apo}</li>{byHand}</ol> : <>
      <ol>
        <li>{apo}</li>
        <li>Install <Away href="https://sourceforge.net/projects/peace-equalizer-apo-extension/">Peace</Away>.</li>
        <li>Click <strong>Import</strong> in Peace and open the downloaded <code>.txt</code> file.</li>
      </ol>
      <details><summary>Without Peace<Icon name="chevron" size={16} /></summary><ol start={2}>{byHand}</ol></details>
    </>,
    Mac: <ol>
      <li>Install <Away href="https://github.com/ronitsingh10/FineTune">FineTune</Away>. It’s free and needs macOS 15 or later.</li>
      <li>{atMost('FineTune', 'superCompact')}</li>
      <li>Click the wand next to your headphones, then <strong>Import ParametricEQ.txt</strong>, and open the downloaded file.</li>
    </ol>,
    Linux: <ol>
      <li>Install <Away href="https://github.com/wwmm/easyeffects">EasyEffects</Away>.</li>
      <li>Add the <strong>Equalizer</strong> effect.</li>
      <li>Click <strong>Import APO</strong> and open the downloaded file.</li>
    </ol>,
    Android: <ol>
      <li>Install <Away href="https://play.google.com/store/apps/details?id=com.maxmpz.equalizer">Poweramp Equalizer</Away> and switch its equalizer to parametric.</li>
      <li>Tap the preset button and hold any preset in the list.</li>
      <li>Tap <strong>Import</strong> and choose the downloaded file.</li>
    </ol>,
    iPhone: <ol>
      <li>Install <Away href="https://apps.apple.com/app/aurispeq/id6820240523">AurisPEQ</Away>. It’s free and needs iOS 27 or later.</li>
      <li>{atMost('AurisPEQ', 'compact')}</li>
      <li>Import the downloaded file, then choose AurisPEQ as the audio output in Control Center. Don’t swipe the app away.</li>
    </ol>,
  }
  return <section className="ex-use" aria-label="Use the file" ref={ref}>
    <div className="seg" role="group" aria-label="Your device">{devices.map(name =>
      <button type="button" key={name} aria-pressed={name === device} onClick={() => setDevice(name)}>{name}</button>)}</div>
    {graphic && device !== 'Windows' ? <p className="ex-use-only">This file needs Equalizer APO on Windows. Other apps may skip its GraphicEQ section.</p> : steps[device]}
    <p>The file includes a preamp. Turn off other EQs and apply this file only once.</p>
  </section>
}
