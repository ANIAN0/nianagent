/**
 * 气泡几何排版纯函数：计算左右越界时的水平回移量，避免气泡被窗口边界裁切。
 */
export function computeBubbleEdgeShift(
  rect: { left: number; right: number },
  viewportWidth: number,
  margin = 8
): number {
  if (rect.left < margin) return margin - rect.left
  if (rect.right > viewportWidth - margin) {
    return viewportWidth - margin - rect.right
  }
  return 0
}
