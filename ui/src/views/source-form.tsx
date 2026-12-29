import { createSignal, For, Show } from 'solid-js'
import { createStore, unwrap } from 'solid-js/store'
import { Button } from '../components/brand'
import { Choice, TextField, Toggle } from '../components/form'
import type { Source, SourceState } from '../engine/types'
import { allowed, call, guardedSources, saveSource, state } from '../store'

const HOURS: [number, string][] = [[60, '1 h'], [180, '3 h'], [360, '6 h'], [720, '12 h'], [1440, '1 day'], [2880, '2 days'], [10080, '1 week']]
/** The first choice follows the provider. */
const AUTO = -1
const CONNECTIONS: [number, string][] = [[AUTO, 'Automatic'], [1, '1'], [2, '2'], [3, '3'], [4, '4'], [5, '5'], [6, '6'], [8, '8'], [0, 'Unlimited']]

const blank = (): Source => ({
  id: '', name: '', adapter: 'm3u', settings: {}, epgUrls: [''], usePlaylistEpg: true, playlistRefreshMin: 1440, epgRefreshMin: 720,
  maxConnections: 1, autoConnections: true, reservedConnections: 0, previews: true, streamFormat: 'auto', userAgent: '', epgShiftMin: 0, enabled: true,
})

/** Adds or edits a source. The first fields come from its adapter. */
export const SourceForm = (props: { source?: SourceState; brief?: boolean; onSaved: (id: string, changed: { playlist: boolean; guide: boolean }) => void; onCancel?: () => void }) => {
  const from = props.source ? structuredCloneSafe(props.source) : blank()
  if (!from.epgUrls.length) from.epgUrls = ['']
  const [form, setForm] = createStore<Source>(from)
  const [error, setError] = createSignal('')
  const [busy, setBusy] = createSignal(false)
  const [more, setMore] = createSignal(!props.brief)
  const adapter = () => state.adapters.find((a) => a.id === form.adapter)!
  const automatic = () => {
    const says = props.source?.status.account?.streams
    return says ? `Your provider says ${says}.` : `Coax asks your provider. If it doesn’t say, Coax keeps to ${form.maxConnections || 'no limit'}.`
  }
  const submit = async () => {
    setBusy(true)
    setError('')
    try {
      const result = await saveSource({ ...unwrap(form), epgUrls: form.epgUrls.filter((u) => u.trim()) })
      props.onSaved(result.id, { playlist: result.playlistChanged, guide: result.guideChanged })
    } catch (problem) {
      setError(typeof problem === 'string' ? problem : (problem as Error).message)
    } finally {
      setBusy(false)
    }
  }
  const reveal = async () => {
    if (guardedSources().some((s) => s.id === form.id) && !(await allowed())) return
    const real = await call<Pick<Source, 'settings' | 'epgUrls'>>('source.reveal', { id: form.id })
    setForm({ settings: real.settings, epgUrls: real.epgUrls.length ? real.epgUrls : [''] })
  }
  return (
    <form class="form" onSubmit={(e) => { e.preventDefault(); void submit() }}>
      <Show when={!props.source}>
        <Choice label="Type of source" value={form.adapter} options={state.adapters.map((a) => [a.id, a.label] as [string, string])} help={adapter().about} onChange={(id) => setForm({ adapter: id, settings: {} })} />
      </Show>
      <TextField label="Name" value={form.name} placeholder="Living room TV" onInput={(name) => setForm('name', name)} />
      <For each={adapter().fields}>
        {(field) => (
          <TextField
            label={field.label} value={form.settings[field.key] ?? ''} placeholder={field.placeholder} help={field.help || undefined}
            type={field.kind === 'password' ? 'password' : 'text'} onInput={(value) => setForm('settings', field.key, value)}
          />
        )}
      </For>
      <For each={form.epgUrls.map((_, i) => i)}>
        {(i) => (
          <TextField
            label={i ? `Guide link ${i + 1}` : 'Guide link'} value={form.epgUrls[i] ?? ''} placeholder="https://example.com/epg.xml"
            help={i === 0 ? 'XMLTV, plain or gzipped. Leave it empty if the source includes a guide.' : 'Used for channels the links above don’t cover.'} onInput={(value) => setForm('epgUrls', i, value)}
          />
        )}
      </For>
      <Choice
        label="Streams allowed at once" value={form.autoConnections ? AUTO : form.maxConnections} options={CONNECTIONS}
        onChange={(n) => setForm(n === AUTO ? { autoConnections: true } : { autoConnections: false, maxConnections: n })}
        help={form.autoConnections ? automatic() : 'What your plan allows across all devices. Coax counts every channel on screen and previews against it.'}
      />
      <Show when={more()} fallback={<Button label="More options" onPress={() => setMore(true)} />}>
        <Choice label="Keep free for other devices" value={form.reservedConnections} options={[[0, 'None'], [1, '1'], [2, '2']]} onChange={(n) => setForm('reservedConnections', n)} help="Previews never use these. The main player still can." />
        <Toggle label="Live previews for this source" value={form.previews} onChange={(v) => setForm('previews', v)} />
        <Choice label="Refresh channels every" value={form.playlistRefreshMin} options={HOURS.slice(2)} onChange={(n) => setForm('playlistRefreshMin', n)} />
        <Choice label="Refresh guide every" value={form.epgRefreshMin} options={HOURS} onChange={(n) => setForm('epgRefreshMin', n)} />
        <Choice label="Guide time correction" value={form.epgShiftMin} options={[[-120, '−2 h'], [-60, '−1 h'], [0, 'None'], [60, '+1 h'], [120, '+2 h']]} onChange={(n) => setForm('epgShiftMin', n)} help="Only if every programme is off by the same amount." />
        <Toggle label="Use the guide named in the playlist" value={form.usePlaylistEpg} onChange={(v) => setForm('usePlaylistEpg', v)} />
        <Choice label="Stream format" value={form.streamFormat} options={[['auto', 'As listed'], ['ts', 'MPEG-TS'], ['hls', 'HLS']]} onChange={(v) => setForm('streamFormat', v)} help="HLS works only if the source offers it." />
        <TextField label="User agent" value={form.userAgent} placeholder="Leave empty unless your provider asks for one" onInput={(v) => setForm('userAgent', v)} />
        <Button label="Add another guide link" icon="plus" onPress={() => setForm('epgUrls', form.epgUrls.length, '')} />
      </Show>
      <Show when={error()}><p class="form__error" role="alert">{error()}</p></Show>
      <div class="buttons" data-nav="row">
        <Button label={busy() ? 'Saving' : props.source ? 'Save changes' : 'Add source'} kind="primary" disabled={busy()} onPress={() => void submit()} />
        <Show when={props.source}><Button label="Show hidden links" onPress={() => void reveal()} /></Show>
        <Show when={props.onCancel}><Button label="Cancel" onPress={() => props.onCancel!()} /></Show>
      </div>
    </form>
  )
}

/** `structuredClone` is missing from older TV engines. */
function structuredCloneSafe(source: SourceState): Source {
  const { stats: _, status: __, ...rest } = JSON.parse(JSON.stringify(source)) as SourceState
  return rest
}
