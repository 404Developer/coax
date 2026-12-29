import type { Account, Channel, Programme } from './engine/types'
import { state } from './store'

let cached: { mode: string; time: Intl.DateTimeFormat } | null = null

/** Local time, in the viewer's preferred clock. */
export function time(seconds: number) {
  const mode = state.prefs.clock
  if (cached?.mode !== mode) {
    const hour12 = mode === 'auto' ? undefined : mode === '12'
    cached = { mode, time: new Intl.DateTimeFormat(undefined, { hour: hour12 === false ? '2-digit' : 'numeric', minute: '2-digit', hour12 }) }
  }
  return cached.time.format(seconds * 1000)
}

export const span = (p: Programme) => `${time(p.start)} – ${time(p.stop)}`

export function day(seconds: number, now: number) {
  const date = new Date(seconds * 1000)
  const midnight = new Date(now * 1000).setHours(0, 0, 0, 0)
  const days = Math.round((new Date(date).setHours(0, 0, 0, 0) - midnight) / 86_400_000)
  if (days === 0) return 'Today'
  if (days === 1) return 'Tomorrow'
  if (days === -1) return 'Yesterday'
  return date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'short' })
}

export const progress = (p: Programme, now: number) => Math.min(1, Math.max(0, (now - p.start) / Math.max(1, p.stop - p.start)))

export function left(p: Programme, now: number) {
  const minutes = Math.max(1, Math.round((p.stop - now) / 60))
  return minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min left` : `${minutes} min left`
}

export const count = (n: number) => n.toLocaleString()

export function ago(seconds: number, now: number) {
  if (!seconds) return 'never'
  const minutes = Math.floor((now - seconds) / 60)
  if (minutes < 1) return 'just now'
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  return hours < 48 ? `${hours} h ago` : `${Math.floor(hours / 24)} days ago`
}

/** What to say about a provider's plan, and whether it needs attention. */
export function plan(account: Account, now: number): { text: string; urgent: boolean } {
  const name = account.trial ? 'trial' : 'plan'
  if (account.state === 'banned' || account.state === 'disabled') return { text: 'Your provider has turned this account off.', urgent: true }
  if (!account.expires) return account.state === 'expired' ? { text: `Your ${name} has ended.`, urgent: true } : { text: `Your provider gives no end date for this ${name}.`, urgent: false }
  const date = new Date(account.expires * 1000)
  const on = date.toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })
  if (account.expires <= now || account.state === 'expired') return { text: account.expires <= now ? `Your ${name} ended on ${on}.` : `Your ${name} has ended.`, urgent: true }
  const days = Math.round((new Date(date).setHours(0, 0, 0, 0) - new Date(now * 1000).setHours(0, 0, 0, 0)) / 86_400_000)
  if (days === 0) return { text: `Your ${name} ends today at ${time(account.expires)}.`, urgent: true }
  if (days === 1) return { text: `Your ${name} ends tomorrow at ${time(account.expires)}.`, urgent: true }
  return { text: `Your ${name} runs until ${on}${days <= 14 ? `, ${days} days from now` : ''}.`, urgent: days <= 7 }
}

/** What a card calls the thing that's on. Channels without guide data still say something useful. */
export const headline = (c: Channel) => c.now?.title ?? c.title

/** "Harbour", "Harbour and Lane", "Harbour, Lane and Quay". */
export const listed = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`)
