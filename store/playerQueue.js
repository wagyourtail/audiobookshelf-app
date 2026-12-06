import { nanoid } from 'nanoid'
import { isSameQueueBook } from '@/utils/playbackQueue'

const QUEUE_PREFERENCE_KEY = 'playbackQueue'

export const state = () => ({
  items: [],
  implicitItems: [],
  loaded: false
})

export const getters = {
  nextItem: (state) => state.items[0] || null,
  hasItems: (state) => state.items.length > 0,
  getItemById: (state) => (id) => state.items.find((item) => item.id === id) || null
}

export const actions = {
  /**
   * Loads the persisted user playback queue once per app session.
   */
  async load({ state, commit }) {
    if (state.loaded) return

    try {
      const serializedQueue = await this.$localStore.getPreferenceByKey(QUEUE_PREFERENCE_KEY)
      const parsedQueue = serializedQueue ? JSON.parse(serializedQueue) : []
      commit('setItems', Array.isArray(parsedQueue) ? parsedQueue.filter((item) => item && item.mediaType === 'book' && !item.implicit) : [])
    } catch (error) {
      console.error('[playerQueue] Failed to load playback queue', error)
      commit('setItems', [])
    } finally {
      commit('setLoaded', true)
    }
  },
  /**
   * Persists the current explicit playback queue.
   */
  async save({ state }) {
    try {
      await this.$localStore.setPreferenceByKey(QUEUE_PREFERENCE_KEY, JSON.stringify(state.items))
    } catch (error) {
      console.error('[playerQueue] Failed to save playback queue', error)
    }
  },
  /**
   * Adds a book to the queue, or returns the existing entry when already queued.
   *
   * @returns {Promise<{added: boolean, item: Object}>} Add result
   */
  async addItem({ state, commit, dispatch }, queueItem) {
    const existingItem = state.items.find((item) => isSameQueueBook(item, queueItem))
    if (existingItem) return { added: false, item: existingItem }

    commit('addItem', queueItem)
    await dispatch('save')
    return { added: true, item: queueItem }
  },
  /**
   * Converts the current implicit series sequence into explicit entries, then appends a book.
   * This is used when the user wants the current series to finish before the selected book.
   *
   * @returns {Promise<{added: boolean, item: Object}>} Add result
   */
  async addItemAfterSeries({ state, commit, dispatch }, queueItem) {
    const actualizedItems = state.implicitItems
      .filter((implicitItem) => !state.items.some((item) => isSameQueueBook(item, implicitItem)))
      .map((implicitItem) => ({ ...implicitItem, id: nanoid(), implicit: false }))
    if (actualizedItems.length) commit('addItems', actualizedItems)

    const existingItem = state.items.find((item) => isSameQueueBook(item, queueItem))
    if (existingItem) {
      if (actualizedItems.length) await dispatch('save')
      return { added: false, item: existingItem }
    }

    commit('addItem', queueItem)
    await dispatch('save')
    return { added: true, item: queueItem }
  },
  async removeItem({ commit, dispatch }, queueItemId) {
    commit('removeItem', queueItemId)
    await dispatch('save')
  },
  async moveItem({ commit, dispatch }, { queueItemId, direction }) {
    commit('moveItem', { queueItemId, direction })
    await dispatch('save')
  },
  async clear({ commit, dispatch }) {
    commit('clearItems')
    await dispatch('save')
  },
  /**
   * Removes matching explicit queue entries when that media is started outside the queue.
   */
  async removeMatchingItem({ state, commit, dispatch }, queueItem) {
    const matchingItem = state.items.find((item) => isSameQueueBook(item, queueItem))
    if (!matchingItem) return false

    commit('removeItem', matchingItem.id)
    await dispatch('save')
    return true
  }
}

export const mutations = {
  setItems(state, items) {
    state.items = items
  },
  setLoaded(state, loaded) {
    state.loaded = loaded
  },
  addItem(state, queueItem) {
    state.items = [...state.items, queueItem]
    state.implicitItems = []
  },
  addItems(state, queueItems) {
    state.items = [...state.items, ...queueItems]
    state.implicitItems = []
  },
  removeItem(state, queueItemId) {
    state.items = state.items.filter((item) => item.id !== queueItemId)
    state.implicitItems = []
  },
  moveItem(state, { queueItemId, direction }) {
    const index = state.items.findIndex((item) => item.id === queueItemId)
    if (index === -1) return

    const nextIndex = direction === 'up' ? index - 1 : index + 1
    if (nextIndex < 0 || nextIndex >= state.items.length) return

    const items = [...state.items]
    const [item] = items.splice(index, 1)
    items.splice(nextIndex, 0, item)
    state.items = items
    state.implicitItems = []
  },
  clearItems(state) {
    state.items = []
    state.implicitItems = []
  },
  setImplicitItems(state, queueItems) {
    state.implicitItems = Array.isArray(queueItems) ? queueItems : []
  }
}
