// Google history may render an accessibility echo immediately followed by a time.
// Try both clock widths: the question itself may end in a digit.
export function cleanPrompt(text: string) {
  const prefix = /^(?:You said:|你说[：:]|您说[：:])\s*/i.exec(text)
  if (!prefix) return text
  const raw = text.slice(prefix[0].length)
  for (const time of [
    /\s*(?:(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},\s+20\d{2}|20\d{2}年\d{1,2}月\d{1,2}日)$/i,
    /(?:上午|下午)?\s*(?:[01]\d|2[0-3]):\d{2}\s*(?:AM|PM)?$/i,
    /(?:上午|下午)?\s*\d:\d{2}\s*(?:AM|PM)?$/i,
  ]) {
    const match = time.exec(raw)
    if (!match) continue
    const echo = raw.slice(0, match.index).trim()
    const half = echo.slice(0, Math.floor(echo.length / 2)).trim()
    if (half && echo.slice(half.length).trim() === half) return half
  }
  return text
}
