import { describe, expect, it } from 'vitest'
import { latest } from '../../ui/src/latest'

describe('taking in the current state', () => {
  const setup = () => {
    const answers: { ok: (v: string) => void; fail: (e: Error) => void }[] = []
    const taken: string[] = []
    return { answers, taken, reload: latest(() => new Promise<string>((ok, fail) => answers.push({ ok, fail })), (v) => taken.push(v)) }
  }

  it('drops an answer that a newer one has overtaken', async () => {
    const { answers, taken, reload } = setup()
    const both = [reload(), reload()]
    answers[1].ok('new')
    await both[1]
    answers[0].ok('old')
    await both[0]
    expect(taken).toEqual(['new'])
  })

  it('takes every answer that comes in order, also after one that failed', async () => {
    const { answers, taken, reload } = setup()
    const all = [reload(), reload(), reload()]
    answers[0].ok('one')
    answers[1].fail(new Error('no'))
    answers[2].ok('three')
    await all[0]
    await expect(all[1]).rejects.toThrow('no')
    await all[2]
    expect(taken).toEqual(['one', 'three'])
  })
})
