import { For, Show } from 'solid-js'
import { time } from '../format'
import { dispatch } from '../nav/keys'
import { clock, go, lockUp, multi, openGuide, openPicker, platform, player, playing, previous, say, setModality, state, update, view, type ViewName } from '../store'
import { Icon, Mark, Wordmark } from './brand'

const TABS: [ViewName, string][] = [['home', 'Home'], ['guide', 'TV Guide'], ['channels', 'Channels'], ['saved', 'Saved'], ['search', 'Search']]

const nameOf = (place: ViewName | 'player') => (place === 'player' ? (multi() ? 'multiview' : playing()?.title) : TABS.find(([id]) => id === place)?.[1] ?? 'Settings')

/** Back by mouse goes straight there; only keys have a list to climb out of first. */
export function mouseBack() {
  setModality('pointer')
  dispatch('back')
}

export const Header = () => (
  <header class="header" classList={{ 'header--guide': view() === 'guide' }}>
    <Wordmark class="header__wordmark" />
    <nav class="pills" data-nav="row" aria-label="Main">
      {/* Remotes have a Back key, and so do keyboards: this one is for the mouse. */}
      <Show when={!platform.tv}>
        <button type="button" class="pill pill--icon" tabindex="-1" aria-label="Back" title={previous() ? `Back to ${nameOf(previous()!)}` : undefined} disabled={!previous()} onClick={mouseBack}>
          <Icon name="back" />
        </button>
      </Show>
      <For each={TABS}>
        {([id, label]) => (
          <button type="button" class="pill" classList={{ 'is-active': view() === id }} data-f data-tab={id} aria-current={view() === id ? 'page' : undefined} onClick={() => (id === 'guide' && view() !== 'guide' ? openGuide() : go(id))}>
            <span class="pill__dot" />{label}
          </button>
        )}
      </For>
      <Show when={player.capacity > 1}>
        <button type="button" class="pill pill--icon" data-f aria-label="Multiview" title="Multiview: watch several channels at once" onClick={() => openPicker()}>
          <Icon name="multi" />
        </button>
      </Show>
      <Show when={state.lock.open && state.lock.on.length}>
        <button type="button" class="pill pill--icon pill--open" data-f aria-label="Lock again" title="Lock again" onClick={() => void lockUp().then(() => say('Locked'))}>
          <Icon name="unlock" />
        </button>
      </Show>
      <button type="button" class="pill pill--icon" classList={{ 'is-active': view() === 'settings' }} data-f data-tab="settings" aria-label={update() ? 'Settings, update available' : 'Settings'} title="Settings" onClick={() => go('settings')}>
        <Icon name="settings" />
        <Show when={update()}><span class="pill__new" /></Show>
      </button>
    </nav>
    <div class="header__clock"><Mark />{time(clock())}</div>
  </header>
)
