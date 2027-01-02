export type Change = { path:string; start:number; length:number; newText:string; version:string }

// TypeScript probes several alternative paths per declaration.
export function checkDependencyLimits(probes:number, loaded:number) {
  if(probes>24000)throw Error("Zu viele Suchpfade für Typabhängigkeiten")
  if(loaded>6000)throw Error("Zu viele Typabhängigkeiten")
}

export function positions(text:string) {
  const starts = [0]
  for (const match of text.matchAll(/\r\n?|\n/g)) starts.push(match.index! + match[0].length)
  return (offset:number) => {
    let lo = 0, hi = starts.length
    while (lo + 1 < hi) {
      const mid = (lo + hi) >>> 1
      if (starts[mid] <= offset) lo = mid
      else hi = mid
    }
    return {line:lo + 1, column:offset - starts[lo] + 1}
  }
}

export function validChanges(text:string, version:string, changes:Change[]) {
  let end = 0, last = -1
  for (const e of [...changes].sort((a,b)=>a.start-b.start)) {
    if (!version || version !== e.version || typeof e.newText !== "string" ||
        !Number.isSafeInteger(e.start) || !Number.isSafeInteger(e.length) ||
        e.length < 0 || e.start < end || last === e.start) return false
    end = e.start + e.length
    last = e.start
    if (end > text.length) return false
    for (const pos of [last,end]) {
      if (pos && text[pos-1] === "\r" && text[pos] === "\n") return false
    }
  }
  return changes.length > 0
}
