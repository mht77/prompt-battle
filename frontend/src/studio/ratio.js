export function parseRatio(aspectRatio) {
  const [width, height] = aspectRatio.split(':').map(Number)
  return width > 0 && height > 0 ? width / height : null
}

// "auto" only gets a shape once the image exists, so guess from the image being edited.
export function frameRatio(generation, previous) {
  if (generation.width && generation.height) return generation.width / generation.height
  return parseRatio(generation.aspect_ratio) ?? (previous ? previous.width / previous.height : 1)
}

// Squares, then wide, then tall, each running from mild to extreme.
export function sortRatios(aspectRatios) {
  const rank = (value) => {
    const ratio = parseRatio(value)
    if (!ratio) return -1
    return ratio >= 1 ? ratio : 100 + 1 / ratio
  }
  return [...aspectRatios].sort((a, b) => rank(a) - rank(b))
}

export const isSlim = (ratio) => ratio < 0.5 || ratio > 2.5
