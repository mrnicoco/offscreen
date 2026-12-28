export class Buffer {
  usual: number; lost: number; holes: number; speed: number; readonly ahead: number
  push(number: number, sound?: Float32Array): void
  rest(): void
  read(left: Float32Array, right: Float32Array): void
}
