export function shorten(text, length = 160) {
  const characters = [...text.trim().replace(/\s+/g, ' ')]
  return characters.length <= length ? characters.join('') : `${characters.slice(0, length - 1).join('').trimEnd()}…`
}
