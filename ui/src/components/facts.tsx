import { createSignal, For, onCleanup, Show } from 'solid-js'
import type { Info } from '../playback/manager'
import { main, player } from '../store'

const EVERY = 1000
/** Seconds to take the rate of pictures from. */
const OVER = 5

const times = (n: number) => (n === 0 ? 'Never' : n === 1 ? 'Once' : `${n} times`)
const seconds = (n: number) => `${n.toFixed(1)} s`

/** How well the channel in front plays. Says nothing about where it comes from. */
export const Playback = () => {
  const [info, setInfo] = createSignal<Info | null>(null)
  const [rate, setRate] = createSignal<number | null>(null)
  let seen: { at: number; pictures: number; dropped: number }[] = []
  let channel = ''
  const look = async () => {
    const next = await player.info().catch(() => null)
    const at = performance.now()
    const { pictures, dropped = 0 } = next ?? {}
    // Another player starts counting from nothing.
    if (channel !== main.channel || pictures === undefined || pictures < (seen[seen.length - 1]?.pictures ?? 0)) seen = []
    channel = main.channel ?? ''
    if (pictures !== undefined) seen.push({ at, pictures, dropped })
    while (seen.length && at - seen[0].at > OVER * 1000 + EVERY / 2) seen.shift()
    const [first, last] = [seen[0], seen[seen.length - 1]]
    setRate(seen.length > 2 ? ((last.pictures - last.dropped - first.pictures + first.dropped) * 1000) / (last.at - first.at) : null)
    setInfo(next)
  }
  void look()
  const timer = setInterval(() => void look(), EVERY)
  onCleanup(() => clearInterval(timer))

  const rows = (i: Info): [string, string | false | undefined][] => [
    ['Picture', !!i.width && `${i.width} × ${i.height}${rate() !== null ? `, ${Math.round(rate()!)} a second` : ''}`],
    ['Interlaced', !!i.picture?.fields && (i.smoothed ? 'Yes, smoothed' : 'Yes')],
    ['Dropped', i.pictures !== undefined && `${i.dropped} of ${i.pictures}`],
    ['Screen', !!i.screen && `${+i.screen.toFixed(2)} Hz`],
    ['Buffer', i.ahead !== undefined && `${seconds(i.ahead)}${i.cushion ? `, aiming for ${i.cushion} s` : ''}`],
    ['Ran dry', times(i.dries)],
    ['Reconnected', times(i.reconnects)],
    ['Repaired', i.repairs !== undefined && times(i.repairs)],
    ['Source', i.formats],
    ['Player', i.player],
    ['Converted', main.converted && 'Yes'],
  ]
  return (
    <Show when={info()}>
      {(i) => <dl class="facts" aria-label="Playback information"><For each={rows(i()).filter((r): r is [string, string] => !!r[1])}>{([name, value]) => <div><dt>{name}</dt><dd>{value}</dd></div>}</For></dl>}
    </Show>
  )
}
