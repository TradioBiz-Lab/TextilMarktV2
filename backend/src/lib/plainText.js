// Kriyaa's chat and the Ask the SOP box show text as it is, so markdown marks the model adds anyway (it is told not to)
// would show as ** and #. This takes them out: **bold** and __bold__ keep their words, a heading keeps its line.
export const plainText = s => String(s || '')
  .replace(/\*\*(.+?)\*\*/gs, '$1')
  .replace(/__(.+?)__/gs, '$1')
  .replace(/^#{1,6}\s+/gm, '')
  .replace(/\*\*/g, '')   // an unpaired ** left over
  .trim()
