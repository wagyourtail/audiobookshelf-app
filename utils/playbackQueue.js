import { nanoid } from 'nanoid'

/**
 * Returns the series entry matching a series id, supporting both the expanded
 * array shape and the filtered single-object shape used by series bookshelf responses.
 *
 * @param {Object} libraryItem - Library item containing book metadata
 * @param {string} seriesId - Series id to match
 * @returns {Object|null} Matching series entry
 */
export function getSeriesEntryForItem(libraryItem, seriesId) {
  const series = libraryItem?.media?.metadata?.series || libraryItem?.media?.series || libraryItem?.series
  if (!series) return null

  const normalizeEntry = (entry) => {
    if (!entry) return null
    if (entry.sequence !== undefined) return entry
    if (entry.bookSeries?.sequence === undefined) return entry
    return { ...entry, sequence: entry.bookSeries.sequence }
  }

  if (Array.isArray(series)) {
    return normalizeEntry(series.find((entry) => entry?.id === seriesId)) || null
  }
  return series.id === seriesId ? normalizeEntry(series) : null
}

/**
 * Compares series sequence values using numeric sequence ordering.
 *
 * @param {string|number} first - First sequence
 * @param {string|number} second - Second sequence
 * @returns {number} Negative, zero, or positive ordering value
 */
export function compareSeriesSequences(first, second) {
  const firstNumber = Number.parseFloat(first)
  const secondNumber = Number.parseFloat(second)
  if (Number.isFinite(firstNumber) && Number.isFinite(secondNumber) && firstNumber !== secondNumber) {
    return firstNumber - secondNumber
  }
  if (Number.isFinite(firstNumber) !== Number.isFinite(secondNumber)) {
    return Number.isFinite(firstNumber) ? -1 : 1
  }
  return String(first).localeCompare(String(second), undefined, {
    numeric: true,
    sensitivity: 'base'
  })
}

/**
 * Creates the serializable queue entry used for user queued and implicit series items.
 *
 * @param {Object} libraryItem - Server or local library item
 * @param {Object} options - Additional queue context
 * @param {Object|null} options.localLibraryItem - Matching downloaded local item
 * @param {string|null} options.serverAddress - Server address the item belongs to
 * @param {string|null} options.serverConnectionConfigId - Server connection config id
 * @param {boolean} options.implicit - Whether this is generated automatically
 * @param {Object|null} options.series - Series entry for automatic continuations
 * @returns {Object|null} Serializable playback queue entry
 */
export function createBookQueueItem(libraryItem, options = {}) {
  if (!libraryItem || libraryItem.mediaType === 'podcast') return null

  const media = libraryItem.media || {}
  const numTracks = media.numTracks ?? (Array.isArray(media.tracks) ? media.tracks.length : 0)
  if (!numTracks) return null
  const metadata = media.metadata || {}
  const isLocal = !!libraryItem.isLocal
  const localLibraryItem = options.localLibraryItem || libraryItem.localLibraryItem || (isLocal ? libraryItem : null)
  const serverLibraryItemId = isLocal ? libraryItem.libraryItemId || null : libraryItem.id
  const localLibraryItemId = localLibraryItem?.id || null
  const authors = Array.isArray(metadata.authors) ? metadata.authors.map((author) => author.name).filter(Boolean) : []
  const authorName = metadata.authorName || authors.join(', ') || ''
  const itemSeries = media.metadata?.series || media.series || libraryItem.series
  const firstSeriesEntry = Array.isArray(itemSeries) ? itemSeries[0] : itemSeries
  const series = options.series || (firstSeriesEntry?.id ? getSeriesEntryForItem(libraryItem, firstSeriesEntry.id) : null)

  return {
    id: options.implicit ? `implicit-${nanoid()}` : nanoid(),
    implicit: !!options.implicit,
    mediaType: 'book',
    serverLibraryItemId,
    localLibraryItemId,
    serverAddress: libraryItem.serverAddress || options.serverAddress || null,
    serverConnectionConfigId: libraryItem.serverConnectionConfigId || options.serverConnectionConfigId || null,
    title: metadata.title || 'Unknown',
    authorName,
    coverPath: media.coverPath || null,
    coverContentUrl: localLibraryItem?.coverContentUrl || libraryItem.coverContentUrl || null,
    duration: media.duration || 0,
    libraryId: libraryItem.libraryId || series?.libraryId || null,
    seriesId: series?.id || null,
    seriesName: series?.name || null,
    seriesSequence: series?.sequence || null,
    seriesLibraryId: series?.libraryId || libraryItem.libraryId || null,
    addedAt: Date.now(),
    libraryItem: {
      id: serverLibraryItemId || localLibraryItemId,
      updatedAt: libraryItem.updatedAt || null,
      isLocal: !serverLibraryItemId && !!localLibraryItemId,
      coverContentUrl: localLibraryItem?.coverContentUrl || libraryItem.coverContentUrl || null,
      media: {
        coverPath: media.coverPath || null,
        metadata: {
          title: metadata.title || 'Unknown',
          authors: Array.isArray(metadata.authors) ? metadata.authors : []
        }
      }
    }
  }
}

/**
 * Checks whether two queue entries refer to the same book.
 *
 * @param {Object} first - First queue entry
 * @param {Object} second - Second queue entry
 * @returns {boolean} True when the entries represent the same media
 */
export function isSameQueueBook(first, second) {
  if (!first || !second) return false
  if (first.serverLibraryItemId && first.serverLibraryItemId === second.serverLibraryItemId) return true
  if (first.localLibraryItemId && first.localLibraryItemId === second.localLibraryItemId) return true
  return false
}

/**
 * Returns shared filtered and sequence-ordered books for a series.
 *
 * @param {Object} series - Series object containing a books array
 * @returns {Array} Ordered audio-capable series books
 */
function getOrderedSeriesBooks(series) {
  const books = Array.isArray(series?.books)
    ? series.books.filter((book) => {
        if (book?.mediaType !== 'book') return false
        const media = book.media || {}
        return !!(media.numTracks ?? (Array.isArray(media.tracks) ? media.tracks.length : 0))
      })
    : []

  return [...books].sort((first, second) => {
    const firstSequence = getSeriesEntryForItem(first, series.id)?.sequence || ''
    const secondSequence = getSeriesEntryForItem(second, series.id)?.sequence || ''
    return compareSeriesSequences(firstSequence, secondSequence)
  })
}

/**
 * Finds all unfinished books after the current book in a series.
 *
 * @param {Object} series - Series object containing a books array
 * @param {Object} context - Current playback context
 * @param {string|null} context.currentServerLibraryItemId - Current server library item id
 * @param {string|null} context.currentSequence - Current book sequence in this series
 * @param {Function} context.isBookFinished - Callback receiving a series book and returning whether it is finished
 * @returns {Array} Remaining unfinished series books in playback order
 */
export function findRemainingUnfinishedSeriesBooks(series, context = {}) {
  const orderedBooks = getOrderedSeriesBooks(series)
  if (!orderedBooks.length) return []

  const currentServerLibraryItemId = context.currentServerLibraryItemId || null
  const currentBook = currentServerLibraryItemId ? orderedBooks.find((book) => book.id === currentServerLibraryItemId) || null : null
  const currentSeriesEntry = currentBook ? getSeriesEntryForItem(currentBook, series.id) : null
  const currentSequence = currentSeriesEntry?.sequence || context.currentSequence || null
  if (!currentSequence) return []

  return orderedBooks.filter((book) => {
    if (currentServerLibraryItemId && book.id === currentServerLibraryItemId) return false
    const sequence = getSeriesEntryForItem(book, series.id)?.sequence
    if (!sequence || compareSeriesSequences(sequence, currentSequence) <= 0) return false
    return !context.isBookFinished?.(book)
  })
}

/**
 * Finds the first unfinished book after the current book in a series.
 *
 * @param {Object} series - Series object containing a books array
 * @param {Object} context - Current playback context
 * @param {string|null} context.currentServerLibraryItemId - Current server library item id
 * @param {string|null} context.currentSequence - Current book sequence in this series
 * @param {Function} context.isBookFinished - Callback receiving a series book and returning whether it is finished
 * @returns {Object|null} Next unfinished series book
 */
export function findNextUnfinishedSeriesBook(series, context = {}) {
  return findRemainingUnfinishedSeriesBooks(series, context)[0] || null
}
