// Qwen3.6 reserves the first page for IQ lookup tables. The Qwen2.5
// worker continues to use the original zero-page module independently.
import { project as standard } from './kernel'
import { iqDot } from './iq'

export function project(
  kind: i32,
  w: i32,
  x: i32,
  y: i32,
  cols: i32,
  rows: i32,
  stride: i32,
): void {
  if (y < 65536 || w < 65536 || x < 65536) unreachable()
  if (kind < 16) {
    standard(kind, w, x, y, cols, rows, stride)
    return
  }
  for (let r = 0; r < rows; r++, w += stride) {
    store<f32>(y + 4 * r, iqDot(kind, w, x, cols))
  }
}
