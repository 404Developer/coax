import { createEffect, createResource, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js'
import { Button, Mark } from '../components/brand'
import { Choice, Toggle } from '../components/form'
import type { Category, SourceState } from '../engine/types'
import { ago, count, plan } from '../format'
import { focus, focusFirst } from '../nav/focus'
import { onAction } from '../nav/keys'
import { mac } from '../platform/mac'
import { allowed, arrival, askPin, call, checkUpdates, clock, guardedSources, installUpdate, leaveSettings, modality, platform, recall, refresh, removeSource, revision, saveSource, say, setLock, setPrefs, state, update, work } from '../store'
import { steady } from '../steady'
import { ReceivePanel, SendChoice, SendPanel } from './pair'
import { SourceForm } from './source-form'

type Section = 'sources' | 'viewing' | 'categories' | 'lock' | 'about'
const SECTIONS: [Section, string][] = [['sources', 'Sources'], ['viewing', 'Viewing'], ['categories', 'Categories'], ['lock', 'PIN lock'], ['about', 'About Coax']]

/** What Back restores. */
interface Memory { section: Section }

export const Settings = () => {
  let side!: HTMLDivElement
  let body!: HTMLDivElement
  const before: Memory | undefined = recall<Memory>('settings', () => ({ section: section() }))
  const [section, setSection] = createSignal<Section>(before?.section ?? 'sources')
  onMount(() => focus(side.querySelector<HTMLElement>('.is-active')))
  onCleanup(leaveSettings)
  onCleanup(onAction((action) => {
    if (action !== 'back' || modality() !== 'keys' || !body.contains(document.activeElement)) return false
    return focus(side.querySelector<HTMLElement>('.is-active'))
  }, 3))
  return (
    <div class="split">
      <div class="side" ref={side}>
        <For each={SECTIONS}>{([id, label]) => <button type="button" class="side__item" classList={{ 'is-active': section() === id }} data-f onClick={() => setSection(id)}>{label}</button>}</For>
      </div>
      <div class="settings" data-scroll="y" ref={body}>
        <Show when={section() === 'sources'}><Sources /></Show>
        <Show when={section() === 'viewing'}><Viewing /></Show>
        <Show when={section() === 'categories'}><Categories /></Show>
        <Show when={section() === 'lock'}><Locks /></Show>
        <Show when={section() === 'about'}><About /></Show>
      </div>
    </div>
  )
}

const Sources = () => {
  let root!: HTMLDivElement
  const [editing, setEditing] = createSignal<SourceState | 'new' | 'send' | 'get' | null>(null)
  const [removing, setRemoving] = createSignal<string | null>(null)
  const [choosing, setChoosing] = createSignal(false)
  const [going, setGoing] = createSignal<{ id: string; name: string }[]>([])
  const send = (sources: SourceState[]) => {
    setChoosing(false)
    setGoing(sources.map(({ id, name }) => ({ id, name })))
    setEditing('send')
  }
  createEffect(on(editing, () => queueMicrotask(() => focusFirst(root)), { defer: true }))
  // The list shows them loading.
  createEffect(on(arrival, () => { if (editing() === 'get') setEditing(null) }, { defer: true }))
  onCleanup(onAction((action) => {
    if (action !== 'back' || !editing()) return false
    setEditing(null)
    return true
  }, 4))
  const failed = (error: unknown) => say(typeof error === 'string' ? error : (error as Error).message)
  const update = (id: string, what: { playlist: boolean; guide: boolean }) => {
    refresh(id, what).then(() => say('Source updated'), failed)
  }
  const locked = (id: string) => state.lock.on.includes(id)
  /** Does it at once, or after the PIN where that is needed. */
  const change = async (needed: boolean, act: () => unknown) => {
    try {
      if (!needed || (await allowed())) await act()
    } catch (error) {
      failed(error)
    }
  }
  return (
    <div ref={root}>
      <Show when={editing()} fallback={
        <>
          <h1 class="page__title">Sources</h1>
          <For each={state.providers} fallback={<p class="quiet">Add a playlist to start watching.</p>}>
            {(s) => (
              <div class="source">
                <div class="source__head"><h2>{s.name}</h2><span class="quiet">{state.adapters.find((a) => a.id === s.adapter)?.label}</span></div>
                <Show when={work[s.id]} fallback={
                  <p class="source__facts">
                    {count(s.stats.channels)} channels in {count(s.stats.groups)} categories. {s.stats.programmes ? `Guide covers ${count(s.stats.linked)} of them.` : 'No guide data.'}
                    {' '}{s.maxConnections ? `${s.maxConnections} ${s.maxConnections === 1 ? 'stream' : 'streams'} at once` : 'No stream limit'}{s.status.account?.streams && s.status.account.streams !== s.maxConnections ? ` (your plan allows ${s.status.account.streams}).` : '.'}
                    <Show when={s.status.account}>{(a) => <span class="source__plan" classList={{ 'is-urgent': plan(a(), clock()).urgent }}>{plan(a(), clock()).text}</span>}</Show>
                    <small>Channels updated {ago(s.status.playlistAt, clock())}, guide {ago(s.status.epgAt, clock())}.{s.stats.onDemand ? ` ${count(s.stats.onDemand)} on-demand titles left out.` : ''}</small>
                  </p>
                }>
                  {(p) => <p class="source__facts source__facts--busy">{p().stage === 'playlist' ? 'Loading channels' : p().stage === 'guide' ? 'Loading the guide' : 'Checking your plan'}{p().count ? `: ${count(p().count)}` : ''}<i class="bar" /></p>}
                </Show>
                <Show when={s.status.playlistError}><p class="form__error">Channels: {s.status.playlistError}{s.stats.channels ? ' The last good list is still in use.' : ''}</p></Show>
                <Show when={s.status.epgError}><p class="form__error">Guide: {s.status.epgError}</p></Show>
                <div class="buttons" data-nav="row">
                  <Button label="Refresh now" disabled={!!work[s.id]} onPress={() => update(s.id, { playlist: true, guide: true })} />
                  <Button label="Edit" onPress={() => void change(locked(s.id), () => setEditing(s))} />
                  <Button label={locked(s.id) ? 'Locked' : 'Lock'} icon={locked(s.id) ? 'lock' : undefined} active={locked(s.id)} onPress={() => void setLock(s.id, s.name, !locked(s.id))} />
                  <Button label={s.enabled ? 'Turn off' : 'Turn on'} onPress={() => void change(locked(s.id), () => saveSource({ ...s, enabled: !s.enabled }))} />
                  <Button label={removing() === s.id ? 'Remove for good' : 'Remove'} active={removing() === s.id} onPress={() => void change(guardedSources().includes(s), () => {
                    if (removing() !== s.id) return void setRemoving(s.id)
                    return removeSource(s.id).then(() => focusFirst(root))
                  })} />
                </div>
              </div>
            )}
          </For>
          <div class="buttons" data-nav="row">
            <Button label="Add source" icon="plus" kind="primary" onPress={() => setEditing('new')} />
            <Show when={platform.finder && state.providers.length}><Button label="Send to a device" icon="tv" onPress={() => void allowed().then((ok) => { if (ok) state.providers.length > 1 ? setChoosing(true) : send(state.providers) })} /></Show>
            <Show when={platform.receiver}><Button label="Get from a device" icon="computer" onPress={() => setEditing('get')} /></Show>
          </div>
          <Show when={choosing()}><SendChoice onChosen={send} onClose={() => setChoosing(false)} /></Show>
          <Show when={platform.callers}><p class="quiet source__pair">To copy sources here, open Coax on the device that has them, then Settings, and choose Send to a device.</p></Show>
        </>
      }>
        {(target) => (
          <Show when={target() !== 'send' && target() !== 'get'} fallback={target() === 'send' ? <SendPanel sources={going()} onClose={() => setEditing(null)} /> : <ReceivePanel onClose={() => setEditing(null)} />}>
            <h1 class="page__title">{target() === 'new' ? 'Add a source' : `Edit ${(target() as SourceState).name}`}</h1>
            <SourceForm
              source={target() === 'new' ? undefined : (target() as SourceState)} onCancel={() => setEditing(null)}
              onSaved={(id, changed) => { setEditing(null); if (changed.playlist || changed.guide) update(id, changed) }}
            />
          </Show>
        )}
      </Show>
    </div>
  )
}

const Viewing = () => (
  <div class="form">
    <h1 class="page__title">Viewing</h1>
    <Toggle label="Live previews" help="Plays a channel when you stay on it for a moment. Each preview uses one of the source’s streams." value={state.prefs.previews} onChange={(previews) => void setPrefs({ previews })} />
    <Show when={state.prefs.previews}>
      <Toggle label="Sound in previews" help="Previews are silent while a channel plays in the corner." value={state.prefs.previewSound} onChange={(previewSound) => void setPrefs({ previewSound })} />
      <Choice label="Start a preview after" value={state.prefs.previewDelayMs} options={[[500, '0.5 s'], [800, '0.8 s'], [1500, '1.5 s'], [3000, '3 s']]} onChange={(previewDelayMs) => void setPrefs({ previewDelayMs })} />
    </Show>
    <Choice
      label="Sleep timer" help={`Stops playing when nobody has ${platform.tv ? 'pressed a button' : 'pressed a key or moved the mouse'} for this long. Coax asks a minute before.`}
      value={state.prefs.sleepAfterMin} options={[[0, 'Off'], [30, '30 minutes'], [60, '1 hour'], [90, '90 minutes'], [120, '2 hours']]} onChange={(sleepAfterMin) => void setPrefs({ sleepAfterMin })}
    />
    <Choice label="Clock" value={state.prefs.clock} options={[['auto', 'Automatic'], ['12', '12-hour'], ['24', '24-hour']]} onChange={(clock) => void setPrefs({ clock })} />
    <Toggle label="Play the full intro every time Coax starts" value={state.prefs.intro} onChange={(intro) => void setPrefs({ intro })} />
    <Toggle label="Playback information" help="Shows the picture rate, dropped pictures, buffer and reconnections on top of what you watch." value={state.prefs.playbackInfo} onChange={(playbackInfo) => void setPrefs({ playbackInfo })} />
    <Show when={platform.matchRate}>
      <Toggle label="Match the screen to the channel" help="Sets the TV to the channel’s own picture rate in full screen, for smoother motion. The screen goes black for a moment when it changes." value={state.prefs.matchRate} onChange={(matchRate) => void setPrefs({ matchRate })} />
    </Show>
    <Show when={__PLATFORM__ === 'desktop'}>
      <Toggle label="Explain conversions" help="When a channel has to be converted for this computer, the player also says why." value={state.prefs.explainConversion} onChange={(explainConversion) => void setPrefs({ explainConversion })} />
    </Show>
  </div>
)

const Categories = () => {
  const [all, { refetch }] = createResource(revision, () => call<Category[]>('categories'), { storage: steady })
  const change = async (id: string, key: 'hiddenGroups' | 'pinnedGroups', on: boolean) => {
    const rest = state.prefs[key].filter((g) => g !== id)
    await setPrefs({ [key]: on ? [...rest, id] : rest })
    await refetch()
  }
  const everything = (hide: boolean) => {
    // Those of a locked source aren't in this list, so they stay as they are.
    const away = (all() ?? []).filter((c) => c.whole).map((c) => c.id)
    const kept = state.prefs.hiddenGroups.filter((g) => away.includes(g.split('|')[0]))
    void setPrefs({ hiddenGroups: hide ? [...kept, ...(all() ?? []).filter((c) => !c.whole).map((c) => c.id)] : kept })
  }
  return (
    <div class="form">
      <h1 class="page__title">Categories</h1>
      <p class="quiet">Hidden categories disappear from Home, the guide and search. Those you add to Home become its rows, in the order you add them. Locked ones need your PIN.</p>
      <div class="buttons" data-nav="row"><Button label="Show all" onPress={() => everything(false)} /><Button label="Hide all" onPress={() => everything(true)} /></div>
      <For each={all.latest}>
        {(c) => (
          <div class="setrow" data-nav="row">
            <span>{c.name}<small>{c.whole ? 'Locked source' : `${count(c.count)} ${c.count === 1 ? 'channel' : 'channels'}`}</small></span>
            <Show when={!c.whole} fallback={<Button label="Type the PIN" icon="lock" onPress={() => void allowed()} />}>
              <Button label={c.pinned ? 'On Home' : 'Add to Home'} active={c.pinned} onPress={() => void change(c.id, 'pinnedGroups', !c.pinned)} />
              <Button label={c.hidden ? 'Hidden' : 'Hide'} active={c.hidden} onPress={() => void change(c.id, 'hiddenGroups', !c.hidden)} />
              <Button label={c.locked ? 'Locked' : 'Lock'} active={c.locked} onPress={() => void setLock(c.id, c.name, !c.locked)} />
            </Show>
          </div>
        )}
      </For>
    </div>
  )
}

/** Everything about the PIN in one place. Locks are set beside what they lock. */
const Locks = () => {
  const things = () => state.lock.on.map((id) => {
    const [provider, group] = [id.split('|')[0], id.slice(id.indexOf('|') + 1)]
    const source = state.providers.find((p) => p.id === provider)?.name ?? ''
    return id === provider ? { id, name: source, about: 'The whole source' } : { id, name: group, about: `Category in ${source}` }
  })
  const change = (task: 'change' | 'off') => void askPin(task).then((ok) => { if (ok) say(task === 'off' ? 'The PIN is off, and nothing is locked' : 'Your PIN is changed') })
  return (
    <div class="form">
      <h1 class="page__title">PIN lock</h1>
      <p class="quiet">Whatever you lock stays out of Home, the guide, search and the channel numbers until someone types the PIN. Lock a playlist under Sources, or a single category under Categories.</p>
      <Show when={state.lock.pin} fallback={<div class="buttons"><Button label="Choose a PIN" kind="primary" icon="lock" onPress={() => void askPin('new')} /></div>}>
        <For each={things()} fallback={<p>Nothing is locked yet.</p>}>
          {(t) => <div class="setrow" data-nav="row"><span>{t.name}<small>{t.about}</small></span><Button label="Unlock" onPress={() => void setLock(t.id, t.name, false)} /></div>}
        </For>
        <div class="buttons" data-nav="row">
          <Button label="Change PIN" onPress={() => change('change')} />
          <Button label="Turn PIN off" onPress={() => change('off')} />
        </div>
        <p class="quiet">The PIN opens everything at once. It all closes again when you press the lock at the top, {platform.tv ? 'leave Coax' : 'close Coax'}, or leave it alone for 30 minutes with nothing playing. Opened here, it closes when you leave Settings.</p>
        <p class="quiet">A lock goes by the category’s name. If your provider renames a category, lock it again, or lock the whole source.</p>
      </Show>
    </div>
  )
}

const KEYS: [string, string][] = platformKeys()

function platformKeys(): [string, string][] {
  if (__PLATFORM__ === 'desktop' || __PLATFORM__ === 'web') {
    return [['Arrow keys, Enter', 'Move and select'], ['Esc or Backspace', 'Back'], ['Page Up, Page Down', 'Previous or next channel'], ['Space', 'Pause'], ['F or F11', 'Full screen'], ...(__PLATFORM__ === 'desktop' ? [['P', 'Picture in picture'] as [string, string]] : []), ['M, + and −', 'Mute and volume'], ['G and /', 'Guide and search'], ['Arrow keys in multiview', 'Choose which channel you hear'], ['Enter in multiview', 'Enlarge that channel'], ['0 to 9', 'Go to a channel number'], ['0 on its own', 'Last channel'], ['Hold Enter or right-click', 'Details']]
  }
  return [['Arrows, OK', 'Move and select'], ['Hold OK', 'Details'], ['Back', 'Back, then stop the mini player'], ['Channel up and down', 'Previous or next channel'], ['Red, green', 'Guide categories and search'], ['Yellow, blue', 'Previous or next day in the guide'], ['0 to 9', 'Go to a channel number'], ['0 on its own', 'Last channel']]
}

const UpdatePanel = () => {
  const [looking, setLooking] = createSignal(false)
  const look = async () => {
    if (looking()) return
    setLooking(true)
    try {
      if (!(await checkUpdates(true))) say('You have the newest Coax')
    } catch (error) {
      say(typeof error === 'string' ? error : "Coax couldn't look for updates. Check the internet connection.")
    } finally {
      setLooking(false)
    }
  }
  const installs = () => !!update() && !!platform.updates!.install
  const label = () => {
    const part = update()?.part
    if (part !== undefined) return `Downloading ${Math.round(part * 100)}%`
    return installs() ? 'Update now' : looking() ? 'Looking' : 'Look for updates'
  }
  return (
    <>
      <h3>Updates</h3>
      <Show when={update()}>
        {(found) => (
          <>
            <p>Coax {found().version} is out.{installs() ? '' : ' This TV can’t install it from here: get the file from github.com/404Developer/coax on a computer, and install it over this version.'}</p>
            <Show when={found().problem}><p class="form__error">{found().problem}</p></Show>
            <Show when={installs()}>
              <p class="quiet">{{ desktop: 'Coax closes and opens again.', android: 'The TV may ask you to allow it, and closes Coax.', webos: 'The TV closes Coax when it’s done. Open it again to carry on.', web: '' }[__PLATFORM__]} Your sources stay.</p>
            </Show>
          </>
        )}
      </Show>
      {/* One button throughout, never disabled: a remote's highlight would have nowhere to stay. */}
      <div class="buttons"><Button label={label()} kind={installs() ? 'primary' : undefined} onPress={() => void (installs() ? installUpdate() : look())} /></div>
      <Toggle label="Look for updates once a day" help="Asks GitHub, where Coax is published. Nothing is installed until you say so." value={state.prefs.updates} onChange={(updates) => void setPrefs({ updates })} />
    </>
  )
}

const About = () => (
  <div class="form about">
    <Show when={!platform.tv} fallback={<Mark class="about__mark" />}><video class="about__film" src="./brand/wordmark-reveal.mp4" autoplay muted playsinline /></Show>
    <p>Version {__VERSION__} for {{ desktop: mac ? 'macOS' : 'Windows', android: 'Android TV', webos: 'LG webOS TV', web: 'the web' }[__PLATFORM__]}. Coax plays the sources you add. It comes with no channels of its own.</p>
    <Show when={platform.updates}><UpdatePanel /></Show>
    <h3>Controls</h3>
    <dl><For each={KEYS}>{([key, what]) => <><dt>{key}</dt><dd>{what}</dd></>}</For></dl>
    <p class="quiet">Your links are encrypted on this device and masked in messages and logs.{__PLATFORM__ === 'desktop' ? ' Some formats are converted with FFmpeg, used under the LGPL.' : ''}</p>
    <Button label="Close" onPress={() => platform.exit()} />
  </div>
)
