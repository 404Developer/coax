/**
 * Asks for the current state and takes it in. Answers can overtake each other,
 * so one that is older than what has been taken in already is dropped.
 */
export function latest<T>(ask: () => Promise<T>, take: (answer: T) => void) {
  let asked = 0
  let taken = 0
  return async () => {
    const mine = ++asked
    const answer = await ask()
    if (mine < taken) return
    taken = mine
    take(answer)
  }
}
