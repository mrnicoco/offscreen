// Measures a WAV file on the disk.
import { open } from 'node:fs/promises'
import { type Measure, Meter } from './loudness.ts'

const rate = 48000

// 24-bit stereo, as `offscreen render` writes it. `also` hears every sample, too.
export async function measure(path: string, also?: { add(l: number, r: number): void }): Promise<Measure> {
  const file = await open(path)
  try {
    const head = Buffer.alloc(4096)
    await file.read(head, 0, head.length, 0)
    let at = 12
    while (head.toString('latin1', at, at + 4) !== 'data') { at += 8 + head.readUInt32LE(at + 4); if (at > 4000) throw new Error(`${path} holds no sound`) }
    const meter = new Meter()
    let left = head.readUInt32LE(at + 4), place = at + 8
    const part = Buffer.alloc(6 * rate)
    while (left >= 6) {
      const { bytesRead } = await file.read(part, 0, Math.min(part.length, left), place)
      if (bytesRead < 6) break
      const whole = bytesRead - bytesRead % 6
      for (let i = 0; i < whole; i += 6) { const l = part.readIntLE(i, 3) / 8388608, r = part.readIntLE(i + 3, 3) / 8388608; meter.add(l, r); also?.add(l, r) }
      left -= whole; place += whole
    }
    return meter.result()
  } finally { await file.close() }
}
