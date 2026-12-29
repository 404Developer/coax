import { For, Show } from 'solid-js'
import { time } from '../format'
import { clock, go, openGuide, openPicker, player, view, type ViewName } from '../store'
import { Icon, Mark, Wordmark } from './brand'

const TABS: [ViewName, string][] = [['home', 'Home'], ['guide', 'TV Guide'], ['channels', 'Channels'], ['saved', 'Saved'], ['search', 'Search']]

export const Header = () => (
  <header class="header" classList={{ 'header--guide': view() === 'guide' }}>
    <Wordmark class="header__wordmark" />
    <nav class="pills" data-nav="row" aria-label="Main">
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
      <button type="button" class="pill pill--icon" classList={{ 'is-active': view() === 'settings' }} data-f data-tab="settings" aria-label="Settings" title="Settings" onClick={() => go('settings')}>
        <Icon name="settings" />
      </button>
    </nav>
    <div class="header__clock"><Mark />{time(clock())}</div>
  </header>
)
