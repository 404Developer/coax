// node tests/e2e/run.mjs <target> [part of a scenario name] [--at-once 3]
import { mkdirSync } from 'node:fs'
import { scenarios } from './scenarios.mjs'
import { startMock, TARGETS } from './targets.mjs'

const args = process.argv.slice(2)
const flag = args.indexOf('--at-once')
const wanted = flag === -1 ? 3 : Number(args.splice(flag, 2)[1])
const [kind = 'web', only = ''] = args
// There is one device to share.
const atOnce = kind === 'android' ? 1 : wanted
if (!TARGETS[kind]) throw new Error(`Unknown target "${kind}". Use one of: ${Object.keys(TARGETS).join(', ')}`)
const shots = `target/e2e/${kind}`
mkdirSync(shots, { recursive: true })

const queue = Object.entries(scenarios).filter(([name]) => name.includes(only))
const results = []
async function worker() {
  for (let job; (job = queue.shift()); ) {
    const [name, run] = job
    const notes = []
    const started = Date.now()
    const mock = await startMock({ args: kind.startsWith('webos') ? ['--no-cors'] : [] })
    let app, page, error
    try {
      app = await TARGETS[kind](mock)
      if (app.reach) mock.url = app.reach(mock.port)
      page = await app.open()
      const slug = name.replace(/\W+/g, '-')
      await run({
        page, mock, kind, app, decoders: app.decoders, together: app.together ?? app.decoders, files: app.files, archive: app.archive, note: (line) => notes.push(line),
        shot: (label) => page.shot(`${shots}/${slug}-${label}.png`),
        restart: async () => { await app.shut(page); page = await app.open(); return page },
      })
    } catch (problem) {
      error = problem
      await page?.shot(`${shots}/FAILED-${name.replace(/\W+/g, '-')}.png`).catch(() => {})
    }
    const logs = (page?.logs ?? []).filter((line) => /^(exception|error)/.test(line))
    if (page) await app.shut(page).catch(() => {})
    app?.clean()
    mock.stop()
    results.push(!error)
    console.log(`${error ? 'FAIL' : 'ok  '} ${name} (${((Date.now() - started) / 1000).toFixed(1)} s)`)
    for (const line of notes) console.log(`       ${line}`)
    if (error) console.log(`       ${String(error.stack ?? error).split('\n').slice(0, 6).join('\n       ')}`)
    for (const line of logs.slice(0, 4)) console.log(`       page ${line}`)
  }
}
await Promise.all(Array.from({ length: atOnce }, worker))
const passed = results.filter(Boolean).length
console.log(`${kind}: ${passed}/${results.length} scenarios passed`)
process.exit(passed === results.length ? 0 : 1)
