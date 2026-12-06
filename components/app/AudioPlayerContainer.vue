<template>
  <div>
    <app-audio-player ref="audioPlayer" :bookmarks="bookmarks" :sleep-timer-running="isSleepTimerRunning" :sleep-time-remaining="sleepTimeRemaining" :serverLibraryItemId="serverLibraryItemId" @selectPlaybackSpeed="showPlaybackSpeedModal = true" @updateTime="handlePlayerTimeUpdate" @showSleepTimer="showSleepTimer" @showBookmarks="showBookmarks" @playbackEnded="handlePlaybackEnded" @playNextQueueItem="handlePlaybackEnded" @playPreviousQueueItem="playPreviousQueueItem" />

    <modals-playback-speed-modal v-model="showPlaybackSpeedModal" :playback-rate.sync="playbackSpeed" @update:playbackRate="updatePlaybackSpeed" @change="changePlaybackSpeed" />
    <modals-sleep-timer-modal v-model="showSleepTimerModal" :current-time="sleepTimeRemaining" :sleep-timer-running="isSleepTimerRunning" :current-end-of-chapter-time="currentEndOfChapterTime" :is-auto="isAutoSleepTimer" @change="selectSleepTimeout" @cancel="cancelSleepTimer" @increase="increaseSleepTimer" @decrease="decreaseSleepTimer" />
    <modals-bookmarks-modal v-model="showBookmarksModal" :bookmarks="bookmarks" :current-time="currentTime" :library-item-id="serverLibraryItemId" :playback-rate="playbackSpeed" @select="selectBookmark" />
  </div>
</template>

<script>
import { AbsAudioPlayer, AbsLogger } from '@/plugins/capacitor'
import { Dialog } from '@capacitor/dialog'
import CellularPermissionHelpers from '@/mixins/cellularPermissionHelpers'
import { createBookQueueItem, findRemainingUnfinishedSeriesBooks, getSeriesEntryForItem } from '@/utils/playbackQueue'

export default {
  data() {
    return {
      isReady: false,
      settingsLoaded: false,
      audioPlayerReady: false,
      stream: null,
      download: null,
      showPlaybackSpeedModal: false,
      showBookmarksModal: false,
      showSleepTimerModal: false,
      playbackSpeed: 1,
      currentTime: 0,
      isSleepTimerRunning: false,
      sleepTimerEndTime: 0,
      sleepTimeRemaining: 0,
      isAutoSleepTimer: false,
      onLocalMediaProgressUpdateListener: null,
      onSleepTimerEndedListener: null,
      onSleepTimerSetListener: null,
      onMediaPlayerChangedListener: null,
      sleepInterval: null,
      currentEndOfChapterTime: 0,
      serverLibraryItemId: null,
      serverEpisodeId: null,
      isAdvancingPlaybackQueue: false,
      implicitNextUpdateTimeout: null,
      implicitNextUpdateToken: 0,
      implicitNextUpdatePromise: null,
      implicitNextUpdateQueued: false,
      playbackHistory: [],
      playbackSessionTimes: {}
    }
  },
  mixins: [CellularPermissionHelpers],
  computed: {
    bookmarks() {
      if (!this.serverLibraryItemId) return []
      return this.$store.getters['user/getUserBookmarksForItem'](this.serverLibraryItemId)
    },
    isIos() {
      return this.$platform === 'ios'
    },
    currentPlaybackSession() {
      return this.$store.state.currentPlaybackSession
    },
    playbackQueueItems() {
      return this.$store.state.playerQueue.items
    },
    nativePlaybackQueueItems() {
      return [...this.playbackQueueItems, ...this.$store.state.playerQueue.implicitItems]
    },
    mediaProgressFinishedSignature() {
      const serverProgress = this.$store.state.user.user?.mediaProgress || []
      const localProgress = this.$store.state.globals.localMediaProgress || []
      const serverFinished = serverProgress.filter((progress) => progress?.isFinished).map((progress) => `s:${progress.libraryItemId}:${progress.episodeId || ''}`)
      const localFinished = localProgress.filter((progress) => progress?.isFinished).map((progress) => `l:${progress.localLibraryItemId}:${progress.localEpisodeId || ''}`)
      return [...serverFinished, ...localFinished].join('|')
    },
    networkConnected() {
      return this.$store.state.networkConnected
    },
    currentServerAddress() {
      return this.$store.getters['user/getServerAddress']
    }
  },
  watch: {
    currentPlaybackSession(playbackSession, previousPlaybackSession) {
      if (playbackSession) this.removeStartedPlaybackQueueEntry(playbackSession)
      if (playbackSession?.id !== previousPlaybackSession?.id) this.recordPlaybackHistoryItem(previousPlaybackSession)
      this.scheduleImplicitNextUpdate()
    },
    playbackQueueItems() {
      this.scheduleImplicitNextUpdate()
    },
    nativePlaybackQueueItems() {
      this.syncNativePlaybackQueueItems()
    },
    mediaProgressFinishedSignature() {
      this.scheduleImplicitNextUpdate()
    },
    networkConnected() {
      this.scheduleImplicitNextUpdate()
    },
    currentServerAddress() {
      this.scheduleImplicitNextUpdate()
    }
  },
  methods: {
    scheduleImplicitNextUpdate() {
      if (this.implicitNextUpdateTimeout) clearTimeout(this.implicitNextUpdateTimeout)
      this.implicitNextUpdateTimeout = setTimeout(() => {
        this.implicitNextUpdateTimeout = null
        this.updateImplicitNext()
      }, 150)
    },
    /** Tracks the latest playback position for each in-memory playback session. */
    handlePlayerTimeUpdate(currentTime) {
      this.currentTime = currentTime
      const playbackSessionId = this.currentPlaybackSession?.id
      if (playbackSessionId) this.playbackSessionTimes[playbackSessionId] = currentTime
    },
    /** Removes an explicit queue entry once its item starts by any playback path, including native fallback. */
    removeStartedPlaybackQueueEntry(playbackSession) {
      const serverLibraryItemId = playbackSession.libraryItemId && !playbackSession.libraryItemId.startsWith('local') ? playbackSession.libraryItemId : playbackSession.localLibraryItem?.libraryItemId || playbackSession.libraryItem?.id || null
      const localLibraryItemId = playbackSession.localLibraryItem?.id || (playbackSession.libraryItemId?.startsWith('local') ? playbackSession.libraryItemId : null)
      this.$store.dispatch('playerQueue/removeMatchingItem', { serverLibraryItemId, localLibraryItemId })
    },
    /** Creates the minimal queue reference needed to restart a previous book. */
    createPlaybackSessionQueueRef(playbackSession) {
      if (!playbackSession || playbackSession.mediaType !== 'book') return null
      const serverLibraryItemId = playbackSession.libraryItemId && !playbackSession.libraryItemId.startsWith('local') ? playbackSession.libraryItemId : playbackSession.localLibraryItem?.libraryItemId || playbackSession.libraryItem?.id || null
      const localLibraryItemId = playbackSession.localLibraryItem?.id || (playbackSession.libraryItemId?.startsWith('local') ? playbackSession.libraryItemId : null)
      if (!serverLibraryItemId && !localLibraryItemId) return null
      const rememberedTime = this.playbackSessionTimes[playbackSession.id]
      return { serverLibraryItemId, localLibraryItemId, currentTime: Number.isFinite(rememberedTime) ? rememberedTime : playbackSession.currentTime }
    },
    /** Records recently played books in memory for queue-based previous-book navigation. */
    recordPlaybackHistoryItem(playbackSession) {
      const queueRef = this.createPlaybackSessionQueueRef(playbackSession)
      if (!queueRef) return
      const lastItem = this.playbackHistory[this.playbackHistory.length - 1]
      if (lastItem && lastItem.serverLibraryItemId === queueRef.serverLibraryItemId && lastItem.localLibraryItemId === queueRef.localLibraryItemId) {
        lastItem.currentTime = queueRef.currentTime
        return
      }
      this.playbackHistory.push(queueRef)
      if (this.playbackHistory.length > 25) this.playbackHistory.shift()
    },
    /** Starts the most recently played book, using queue history rather than series order. */
    async playPreviousQueueItem() {
      const previousItem = this.playbackHistory.pop()
      if (!previousItem) return

      let libraryItemId = previousItem.serverLibraryItemId
      if (previousItem.localLibraryItemId) {
        try {
          if (await this.$db.getLocalLibraryItem(previousItem.localLibraryItemId)) {
            libraryItemId = previousItem.localLibraryItemId
          }
        } catch (error) {
          console.error('[playerQueue] Failed to validate previous local item', error)
        }
      }
      if (!libraryItemId) return

      const payload = { libraryItemId }
      if (libraryItemId === previousItem.localLibraryItemId && previousItem.serverLibraryItemId) {
        payload.serverLibraryItemId = previousItem.serverLibraryItemId
      }
      if (Number.isFinite(previousItem.currentTime)) {
        payload.startTime = previousItem.currentTime
      }
      await this.playLibraryItem(payload)
    },
    /** Mirrors the effective queue into the native service for screen-off continuation. */
    syncNativePlaybackQueueItems() {
      const items = this.nativePlaybackQueueItems.map((item) => ({
        serverLibraryItemId: item.serverLibraryItemId || null,
        localLibraryItemId: item.localLibraryItemId || null
      }))
      AbsAudioPlayer.setPlaybackQueueItems({ items }).catch((error) => {
        console.error('[playerQueue] Failed to sync native queue items', error)
      })
    },
    getCurrentServerLibraryItemId() {
      const playbackSession = this.currentPlaybackSession
      if (!playbackSession) return null
      if (playbackSession.libraryItemId && !playbackSession.libraryItemId.startsWith('local')) return playbackSession.libraryItemId
      return playbackSession.localLibraryItem?.libraryItemId || playbackSession.libraryItem?.id || null
    },
    getCurrentSeriesEntries() {
      const playbackSession = this.currentPlaybackSession
      const series = playbackSession?.mediaMetadata?.series || playbackSession?.libraryItem?.media?.metadata?.series || playbackSession?.localLibraryItem?.media?.metadata?.series
      if (!series) return []
      return Array.isArray(series) ? series.filter((entry) => entry?.id) : series.id ? [series] : []
    },
    /**
     * Returns the item whose series should generate the implicit continuation.
     * Explicit queue entries are authoritative, so the last explicit entry becomes the anchor;
     * otherwise the currently playing book is the anchor.
     *
     * @returns {Object|null} Series continuation context
     */
    getImplicitSeriesContext() {
      const lastQueueItem = this.playbackQueueItems[this.playbackQueueItems.length - 1]
      if (lastQueueItem) {
        if (!lastQueueItem.seriesId || lastQueueItem.seriesSequence === null || lastQueueItem.seriesSequence === undefined) return null
        return {
          seriesEntry: {
            id: lastQueueItem.seriesId,
            sequence: lastQueueItem.seriesSequence,
            libraryId: lastQueueItem.seriesLibraryId || lastQueueItem.libraryId || null
          },
          currentServerLibraryItemId: lastQueueItem.serverLibraryItemId || null,
          serverAddress: lastQueueItem.serverAddress || null
        }
      }

      const playbackSession = this.currentPlaybackSession
      if (!playbackSession || playbackSession.mediaType !== 'book') return null
      const seriesEntry = this.getCurrentSeriesEntries().find((entry) => entry?.id && entry.sequence !== null && entry.sequence !== undefined)
      if (!seriesEntry) return null
      return {
        seriesEntry,
        currentServerLibraryItemId: this.getCurrentServerLibraryItemId(),
        serverAddress: playbackSession.serverAddress || null
      }
    },
    /**
     * Fetches a library item as a fallback when the playback session does not carry series metadata.
     *
     * @returns {Promise<Object|null>} Series continuation context
     */
    async resolveSeriesContextFromServerItem(serverLibraryItemId, serverAddress) {
      if (!serverLibraryItemId) return null
      const libraryItem = await this.$nativeHttp.get(`/api/items/${serverLibraryItemId}?expanded=1`).catch((error) => {
        console.error('[playerQueue] Failed to fetch queue anchor item', error)
        return null
      })
      const series = libraryItem?.media?.metadata?.series
      const firstSeriesEntry = Array.isArray(series) ? series[0] : series
      if (!firstSeriesEntry?.id) return null
      const seriesEntry = getSeriesEntryForItem(libraryItem, firstSeriesEntry.id)
      if (!seriesEntry || seriesEntry.sequence === null || seriesEntry.sequence === undefined) return null
      return {
        seriesEntry: { ...seriesEntry, libraryId: seriesEntry.libraryId || libraryItem.libraryId || null },
        currentServerLibraryItemId: serverLibraryItemId,
        serverAddress: serverAddress || null
      }
    },
    /**
     * Fetches all books in a series using the library items endpoint. The series endpoint itself
     * does not include its books.
     *
     * @param {Object} series - Series object containing id and libraryId
     * @returns {Promise<Array|null>} Series library items, or null when the lookup fails
     */
    async fetchSeriesBooks(series) {
      if (!series?.id || !series?.libraryId) return []

      const books = []
      const limit = 100
      let page = 0
      let total = Infinity

      while (books.length < total && page < 25) {
        const searchParams = new URLSearchParams()
        searchParams.set('filter', `series.${this.$encode(series.id)}`)
        searchParams.set('limit', String(limit))
        searchParams.set('page', String(page))
        searchParams.set('minified', '1')

        const payload = await this.$nativeHttp.get(`/api/libraries/${series.libraryId}/items?${searchParams}`).catch((error) => {
          console.error('[playerQueue] Failed to fetch series books', error)
          return null
        })
        if (!payload?.results) return null

        books.push(...payload.results)
        total = payload.total ?? books.length
        page += 1
      }

      return books
    },
    /**
     * Resolves remaining downloaded books in a series using only local library data.
     * This is the offline fallback when series data cannot be fetched from the server.
     *
     * @param {Object} seriesEntry - Current book series entry
     * @returns {Promise<Array>} Remaining local library items in series order
     */
    async findLocalSeriesRemainingBooks(seriesEntry) {
      let localLibraryItems = []
      try {
        localLibraryItems = (await this.$db.getLocalLibraryItems('book')) || []
      } catch (error) {
        console.error('[playerQueue] Failed to load local series books', error)
        return []
      }

      const seriesBooks = localLibraryItems.filter((libraryItem) => getSeriesEntryForItem(libraryItem, seriesEntry.id))
      return findRemainingUnfinishedSeriesBooks(
        { id: seriesEntry.id, books: seriesBooks },
        {
          currentSequence: seriesEntry.sequence,
          isBookFinished: (book) => !!this.$store.getters['globals/getLocalMediaProgressById'](book.id)?.isFinished
        }
      )
    },
    /**
     * Resolves the visible automatic series continuation for the current book.
     * Concurrent callers share the same update, and a final update runs when state changes mid-flight.
     * The result is intentionally not persisted because it is derived state.
     *
     * @returns {Promise<Object|null>} Resolved implicit queue item
     */
    updateImplicitNext() {
      if (this.implicitNextUpdatePromise) {
        this.implicitNextUpdateQueued = true
        return this.implicitNextUpdatePromise
      }

      const updatePromise = (async () => {
        let queueItem = null
        do {
          this.implicitNextUpdateQueued = false
          queueItem = await this.resolveImplicitNext()
        } while (this.implicitNextUpdateQueued)
        return queueItem
      })().finally(() => {
        this.implicitNextUpdatePromise = null
        this.implicitNextUpdateQueued = false
      })

      this.implicitNextUpdatePromise = updatePromise
      return updatePromise
    },
    /**
     * Performs the series continuation lookup for the current playback session.
     *
     * @returns {Promise<Object|null>} First resolved implicit queue item
     */
    async resolveImplicitNext() {
      const updateToken = ++this.implicitNextUpdateToken
      const finishUpdate = (queueItems) => {
        if (updateToken !== this.implicitNextUpdateToken) return null
        const items = Array.isArray(queueItems) ? queueItems.filter(Boolean) : []
        this.$store.commit('playerQueue/setImplicitItems', items)
        return items[0] || null
      }

      try {
        let seriesContext = this.getImplicitSeriesContext()
        if (!seriesContext) {
          const lastQueueItem = this.playbackQueueItems[this.playbackQueueItems.length - 1]
          const fallbackServerItemId = lastQueueItem?.serverLibraryItemId || this.getCurrentServerLibraryItemId()
          const fallbackServerAddress = lastQueueItem?.serverAddress || this.currentPlaybackSession?.serverAddress || null
          seriesContext = await this.resolveSeriesContextFromServerItem(fallbackServerItemId, fallbackServerAddress)
          if (updateToken !== this.implicitNextUpdateToken) return null
        }
        if (!seriesContext) {
          return finishUpdate([])
        }

        const seriesEntry = seriesContext.seriesEntry
        const currentServerLibraryItemId = seriesContext.currentServerLibraryItemId
        const currentServerAddress = this.$store.getters['user/getServerAddress']
        const canUseServer = !!currentServerLibraryItemId && !!currentServerAddress && (!seriesContext.serverAddress || seriesContext.serverAddress === currentServerAddress)

        let remainingBooks = []
        let usingLocalBooks = false
        let serverSeriesResolved = false

        if (canUseServer) {
          const series = await this.$nativeHttp.get(`/api/series/${seriesEntry.id}`).catch((error) => {
            console.error('[playerQueue] Failed to fetch series', error)
            return null
          })
          if (updateToken !== this.implicitNextUpdateToken) return null

          if (series) {
            const seriesBooks = Array.isArray(series.books) && series.books.length ? series.books : await this.fetchSeriesBooks({ ...series, libraryId: series.libraryId || seriesEntry.libraryId })
            if (updateToken !== this.implicitNextUpdateToken) return null

            if (seriesBooks) serverSeriesResolved = true
            remainingBooks = seriesBooks
              ? findRemainingUnfinishedSeriesBooks(
                  { ...series, books: seriesBooks },
                  {
                    currentServerLibraryItemId,
                    currentSequence: seriesEntry.sequence,
                    isBookFinished: (book) => {
                      const serverProgress = this.$store.getters['user/getUserMediaProgress'](book.id)
                      const localProgress = this.$store.getters['globals/getLocalMediaProgressByServerItemId'](book.id)
                      return !!serverProgress?.isFinished || !!localProgress?.isFinished
                    }
                  }
                )
              : []
          }
        }

        if (!remainingBooks.length && !serverSeriesResolved) {
          remainingBooks = await this.findLocalSeriesRemainingBooks(seriesEntry)
          usingLocalBooks = true
          if (updateToken !== this.implicitNextUpdateToken) return null
        }

        if (!remainingBooks.length) return finishUpdate([])

        let localItemsByServerId = {}
        if (!usingLocalBooks) {
          try {
            const localLibraryItems = (await this.$db.getLocalLibraryItems('book')) || []
            localItemsByServerId = Object.fromEntries(localLibraryItems.filter((item) => item?.libraryItemId).map((item) => [item.libraryItemId, item]))
          } catch (error) {
            console.error('[playerQueue] Failed to check for local series books', error)
          }
          if (updateToken !== this.implicitNextUpdateToken) return null
        }

        const queueItems = []
        for (const book of remainingBooks) {
          const localLibraryItem = usingLocalBooks ? book : localItemsByServerId[book.id] || null

          const nextBookSeriesEntry = getSeriesEntryForItem(book, seriesEntry.id) || seriesEntry
          const queueItem = createBookQueueItem(book, {
            localLibraryItem,
            serverAddress: currentServerAddress,
            serverConnectionConfigId: this.$store.getters['user/getServerConnectionConfigId'],
            implicit: true,
            series: nextBookSeriesEntry
          })
          if (queueItem) queueItems.push(queueItem)
        }

        return finishUpdate(queueItems)
      } catch (error) {
        console.error('[playerQueue] Failed to resolve next series book', error)
        return finishUpdate([])
      }
    },
    /**
     * Starts the next explicit queue item, or the implicit series continuation when the queue is empty.
     */
    async handlePlaybackEnded() {
      if (this.isAdvancingPlaybackQueue) return
      if (!this.currentPlaybackSession || this.currentPlaybackSession.mediaType !== 'book') return

      await AbsLogger.info({ tag: 'AudioPlayerContainer', message: `handlePlaybackEnded: Received playback end for session ${this.currentPlaybackSession.id}` })
      this.isAdvancingPlaybackQueue = true
      try {
        const explicitQueueItem = this.playbackQueueItems[0] || null
        let nextQueueItem = explicitQueueItem || this.$store.state.playerQueue.implicitItems[0]
        if (!nextQueueItem && !explicitQueueItem) {
          nextQueueItem = await this.updateImplicitNext()
        }
        if (!nextQueueItem) {
          await AbsLogger.info({ tag: 'AudioPlayerContainer', message: 'handlePlaybackEnded: No explicit queue item or next series book available' })
          return
        }

        let localLibraryItem = null
        if (nextQueueItem.localLibraryItemId) {
          try {
            localLibraryItem = await this.$db.getLocalLibraryItem(nextQueueItem.localLibraryItemId)
          } catch (error) {
            console.error('[playerQueue] Failed to validate queued local item', error)
          }
        }

        const useLocalCopy = !!localLibraryItem
        const libraryItemId = useLocalCopy ? nextQueueItem.localLibraryItemId : nextQueueItem.serverLibraryItemId
        if (!libraryItemId) {
          if (explicitQueueItem) await this.$store.dispatch('playerQueue/removeItem', explicitQueueItem.id)
          return
        }

        if (!useLocalCopy) {
          const currentServerAddress = this.$store.getters['user/getServerAddress']
          const currentServerConnectionConfigId = this.$store.getters['user/getServerConnectionConfigId']
          if (!currentServerAddress || (nextQueueItem.serverAddress && nextQueueItem.serverAddress !== currentServerAddress)) return
          if (nextQueueItem.serverConnectionConfigId && currentServerConnectionConfigId && nextQueueItem.serverConnectionConfigId !== currentServerConnectionConfigId) return
        }

        const payload = { libraryItemId }
        if (useLocalCopy && nextQueueItem.serverLibraryItemId) {
          payload.serverLibraryItemId = nextQueueItem.serverLibraryItemId
        }
        const started = await this.playLibraryItem(payload)
        if (started && explicitQueueItem) {
          await this.$store.dispatch('playerQueue/removeItem', explicitQueueItem.id)
        }
      } finally {
        this.isAdvancingPlaybackQueue = false
      }
    },
    showBookmarks() {
      this.showBookmarksModal = true
    },
    selectBookmark(bookmark) {
      this.showBookmarksModal = false
      if (!bookmark || isNaN(bookmark.time)) return
      const bookmarkTime = Number(bookmark.time)
      if (this.$refs.audioPlayer) {
        this.$refs.audioPlayer.seek(bookmarkTime)
      }
    },
    onSleepTimerEnded({ value: currentPosition }) {
      this.isSleepTimerRunning = false
      if (currentPosition) {
        console.log('Sleep Timer Ended Current Position: ' + currentPosition)
      }
    },
    onSleepTimerSet(payload) {
      const { value: sleepTimeRemaining, isAuto } = payload
      console.log('SLEEP TIMER SET', JSON.stringify(payload))
      if (sleepTimeRemaining === 0) {
        console.log('Sleep timer canceled')
        this.isSleepTimerRunning = false
      } else {
        this.isSleepTimerRunning = true
      }

      this.isAutoSleepTimer = !!isAuto
      this.sleepTimeRemaining = sleepTimeRemaining
    },
    showSleepTimer() {
      if (this.$refs.audioPlayer && this.$refs.audioPlayer.currentChapter) {
        this.currentEndOfChapterTime = Math.floor(this.$refs.audioPlayer.currentChapter.end)
      } else {
        this.currentEndOfChapterTime = 0
      }
      this.showSleepTimerModal = true
    },
    async selectSleepTimeout({ time, isChapterTime }) {
      console.log('Setting sleep timer', time, isChapterTime)
      var res = await AbsAudioPlayer.setSleepTimer({ time: String(time), isChapterTime })
      if (!res.success) {
        return this.$toast.error('Sleep timer did not set, invalid time')
      }
    },
    increaseSleepTimer() {
      // Default time to increase = 5 min
      AbsAudioPlayer.increaseSleepTime({ time: '300000' })
    },
    decreaseSleepTimer() {
      AbsAudioPlayer.decreaseSleepTime({ time: '300000' })
    },
    async cancelSleepTimer() {
      console.log('Canceling sleep timer')
      await AbsAudioPlayer.cancelSleepTimer()
    },
    streamClosed() {
      console.log('Stream Closed')
    },
    streamProgress(data) {
      if (!data.numSegments) return
      const chunks = data.chunks
      if (this.$refs.audioPlayer) {
        this.$refs.audioPlayer.setChunksReady(chunks, data.numSegments)
      }
    },
    streamReady() {
      console.log('[StreamContainer] Stream Ready')
      if (this.$refs.audioPlayer) {
        this.$refs.audioPlayer.setStreamReady()
      }
    },
    streamReset({ streamId, startTime }) {
      console.log('received stream reset', streamId, startTime)
      if (this.$refs.audioPlayer) {
        if (this.stream && this.stream.id === streamId) {
          this.$refs.audioPlayer.resetStream(startTime)
        }
      }
    },
    updatePlaybackSpeed(speed) {
      if (this.$refs.audioPlayer) {
        console.log(`[AudioPlayerContainer] Update Playback Speed: ${speed}`)
        this.$refs.audioPlayer.setPlaybackSpeed(speed)
      }
    },
    changePlaybackSpeed(speed) {
      console.log(`[AudioPlayerContainer] Change Playback Speed: ${speed}`)
      this.$store.dispatch('user/updateUserSettings', { playbackRate: speed })
    },
    settingsUpdated(settings) {
      console.log(`[AudioPlayerContainer] Settings Update | PlaybackRate: ${settings.playbackRate}`)
      this.playbackSpeed = settings.playbackRate
      if (this.$refs.audioPlayer && this.$refs.audioPlayer.currentPlaybackRate !== settings.playbackRate) {
        console.log(`[AudioPlayerContainer] PlaybackRate Updated: ${this.playbackSpeed}`)
        this.$refs.audioPlayer.setPlaybackSpeed(this.playbackSpeed)
      }

      // Settings have been loaded (at least once, so it's safe to kickoff onReady)
      if (!this.settingsLoaded) {
        this.settingsLoaded = true
        this.notifyOnReady()
      }
    },
    closeStreamOnly() {
      // If user logs out or disconnects from server and not playing local
      if (this.$refs.audioPlayer && !this.$refs.audioPlayer.isLocalPlayMethod) {
        this.$refs.audioPlayer.closePlayback()
      }
    },
    castLocalItem() {
      if (!this.serverLibraryItemId) {
        this.$toast.error(`Cannot cast locally downloaded media`)
      } else {
        // Change to server library item
        this.playServerLibraryItemAndCast(this.serverLibraryItemId, this.serverEpisodeId)
      }
    },
    playServerLibraryItemAndCast(libraryItemId, episodeId) {
      var playbackRate = 1
      if (this.$refs.audioPlayer) {
        playbackRate = this.$refs.audioPlayer.currentPlaybackRate || 1
      }
      AbsAudioPlayer.prepareLibraryItem({ libraryItemId, episodeId, playWhenReady: false, playbackRate })
        .then((data) => {
          if (data.error) {
            const errorMsg = data.error || 'Failed to play'
            this.$toast.error(errorMsg)
          } else {
            console.log('Library item play response', JSON.stringify(data))
            AbsAudioPlayer.requestSession()
          }
        })
        .catch((error) => {
          console.error('Failed', error)
          this.$toast.error('Failed to play')
        })
    },
    async playLibraryItem(payload) {
      await AbsLogger.info({ tag: 'AudioPlayerContainer', message: `playLibraryItem: Received play request for library item ${payload.libraryItemId} ${payload.episodeId ? `episode ${payload.episodeId}` : ''}` })
      const libraryItemId = payload.libraryItemId
      const episodeId = payload.episodeId
      const startTime = payload.startTime
      const startWhenReady = !payload.paused

      const isLocal = libraryItemId.startsWith('local')
      if (!isLocal) {
        const hasPermission = await this.checkCellularPermission('streaming')
        if (!hasPermission) {
          this.$store.commit('setPlayerDoneStartingPlayback')
          return false
        }
      }

      // When playing local library item and can also play this item from the server
      //   then store the server library item id so it can be used if a cast is made
      const serverLibraryItemId = payload.serverLibraryItemId || null
      const serverEpisodeId = payload.serverEpisodeId || null

      if (isLocal && this.$store.state.isCasting) {
        const { value } = await Dialog.confirm({
          title: 'Warning',
          message: `Cannot cast downloaded media items. Confirm to close cast and play on your device.`
        })
        if (!value) {
          this.$store.commit('setPlayerDoneStartingPlayback')
          return false
        }
      }

      // if already playing this item then jump to start time
      if (this.$store.getters['getIsMediaStreaming'](libraryItemId, episodeId)) {
        console.log('Already streaming item', startTime)
        if (startTime !== undefined && startTime !== null) {
          // seek to start time
          AbsAudioPlayer.seek({ value: startTime })
        } else if (this.$refs.audioPlayer) {
          this.$refs.audioPlayer.play()
        }
        await this.$store.dispatch('playerQueue/removeMatchingItem', {
          serverLibraryItemId: isLocal ? serverLibraryItemId : libraryItemId,
          localLibraryItemId: isLocal ? libraryItemId : null
        })
        this.$store.commit('setPlayerDoneStartingPlayback')
        return true
      }

      this.serverLibraryItemId = null
      this.serverEpisodeId = null

      let playbackRate = 1
      if (this.$refs.audioPlayer) {
        playbackRate = this.$refs.audioPlayer.currentPlaybackRate || 1
      }

      console.log('Called playLibraryItem', libraryItemId)
      const preparePayload = { libraryItemId, episodeId, playWhenReady: startWhenReady, playbackRate }
      if (startTime !== undefined && startTime !== null) preparePayload.startTime = startTime

      try {
        const data = await AbsAudioPlayer.prepareLibraryItem(preparePayload)
        if (data.error) {
          const errorMsg = data.error || 'Failed to play'
          this.$toast.error(errorMsg)
          return false
        }

        console.log('Library item play response', JSON.stringify(data))
        if (!libraryItemId.startsWith('local')) {
          this.serverLibraryItemId = libraryItemId
        } else {
          this.serverLibraryItemId = serverLibraryItemId
        }
        if (episodeId && !episodeId.startsWith('local')) {
          this.serverEpisodeId = episodeId
        } else {
          this.serverEpisodeId = serverEpisodeId
        }

        await this.$store.dispatch('playerQueue/removeMatchingItem', {
          serverLibraryItemId: isLocal ? serverLibraryItemId : libraryItemId,
          localLibraryItemId: isLocal ? libraryItemId : null
        })
        return true
      } catch (error) {
        console.error('Failed', error)
        this.$toast.error('Failed to play')
        return false
      } finally {
        this.$store.commit('setPlayerDoneStartingPlayback')
      }
    },
    pauseItem() {
      if (this.$refs.audioPlayer && this.$refs.audioPlayer.isPlaying) {
        this.$refs.audioPlayer.pause()
      }
    },
    onLocalMediaProgressUpdate(localMediaProgress) {
      console.log('Got local media progress update', localMediaProgress.progress, JSON.stringify(localMediaProgress))
      this.$store.commit('globals/updateLocalMediaProgress', localMediaProgress)
    },
    onMediaPlayerChanged(data) {
      this.$store.commit('setMediaPlayer', data.value)
    },
    onReady() {
      // The UI is reporting elsewhere we are ready
      this.isReady = true
      this.notifyOnReady()
    },
    notifyOnReady() {
      // TODO: was used on iOS to open last played media. May be removed
      if (!this.isIos) return

      // If settings aren't loaded yet, native player will receive incorrect settings
      console.log('Notify on ready... settingsLoaded:', this.settingsLoaded, 'isReady:', this.isReady)
      if (this.settingsLoaded && this.isReady && this.$store.state.isFirstAudioLoad) {
        this.$store.commit('setIsFirstAudioLoad', false) // Only run this once on app launch
        AbsAudioPlayer.onReady()
      }
    },
    playbackTimeUpdate(currentTime) {
      this.$refs.audioPlayer?.seek(currentTime)
    },
    /**
     * Fetch the current user's media progress from the server for a given library item / episode.
     * Returns the server media progress object, or null if the request fails, times out, or the
     * response doesn't match the requested library item.
     *
     * The audio player's loading state is shown while the request is in flight so the user
     * doesn't tap play before we have a chance to update the timestamps. The request timeout
     * is 7 seconds so a slow/unresponsive server doesn't block the user for long.
     */
    async getServerMediaProgressForCurrentSession() {
      if (!this.$store.state.user.user || !this.$store.state.networkConnected) return null
      const libraryItemId = this.currentPlaybackSession?.libraryItemId
      const episodeId = this.currentPlaybackSession?.episodeId
      if (!libraryItemId) return null

      if (this.$refs.audioPlayer?.isCheckingServerProgress) {
        console.log('[AudioPlayerContainer] getServerMediaProgressForCurrentSession: already checking server progress')
        return null
      }

      const url = episodeId ? `/api/me/progress/${libraryItemId}/${episodeId}` : `/api/me/progress/${libraryItemId}`

      this.$refs.audioPlayer?.setIsCheckingServerProgress(true)
      try {
        const data = await this.$nativeHttp.get(url, { connectTimeout: 7000, readTimeout: 7000 })
        if (!data || data.libraryItemId !== libraryItemId) return null
        return data
      } catch (error) {
        console.error('[AudioPlayerContainer] Failed to get server media progress', error)
        return null
      } finally {
        this.$refs.audioPlayer?.setIsCheckingServerProgress(false)
      }
    },
    getLocalMediaProgressForCurrentSession() {
      if (!this.currentPlaybackSession) return null
      return this.$store.getters['globals/getLocalMediaProgressById'](this.currentPlaybackSession.localLibraryItem?.id, this.currentPlaybackSession.localEpisodeId)
    },
    /**
     * Sync the server media progress with the local media progress
     */
    async syncServerMediaProgressWithLocalMediaProgress(localMediaProgressId, serverMediaProgress) {
      try {
        const newLocalMediaProgress = await this.$db.syncServerMediaProgressWithLocalMediaProgress({
          localMediaProgressId,
          mediaProgress: serverMediaProgress
        })
        if (newLocalMediaProgress?.id) {
          this.$store.commit('globals/updateLocalMediaProgress', newLocalMediaProgress)
        }
      } catch (error) {
        console.error('[AudioPlayerContainer] Failed to sync server progress with local media progress', error)
      }
    },
    /**
     * Check if the server media progress is more recent than the local media progress and sync if so
     */
    async checkSyncServerProgressWithLocalProgress(localMediaProgress) {
      if (!localMediaProgress) return
      console.log('[AudioPlayerContainer] checkSyncServerProgressWithLocalProgress: checking server media progress for local media item open in player')
      const serverMediaProgress = await this.getServerMediaProgressForCurrentSession()
      if (!serverMediaProgress?.lastUpdate || serverMediaProgress.lastUpdate <= localMediaProgress.lastUpdate) return

      console.log('[AudioPlayerContainer] checkSyncServerProgressWithLocalProgress: server progress is more recent than local progress. Server current time:', serverMediaProgress.currentTime, 'vs local', localMediaProgress.currentTime, `(server lastUpdate=${serverMediaProgress.lastUpdate} > local lastUpdate=${localMediaProgress.lastUpdate})`)
      if (!this.$refs.audioPlayer?.isPlaying && serverMediaProgress.currentTime !== localMediaProgress.currentTime) {
        // Use seek() so the native audio player's current session is updated
        this.$refs.audioPlayer.seek(serverMediaProgress.currentTime)
      }

      await this.syncServerMediaProgressWithLocalMediaProgress(localMediaProgress.id, serverMediaProgress)
    },
    /**
     * When socket is reconnected after a delay, if a local media item is open in the player (paused)
     * we fetch the server media progress and sync it if it is more recent than the local progress
     *
     * If there is no socket connection we may have missed external progress updates
     */
    async socketReconnected() {
      if (!this.currentPlaybackSession) return
      // dont update timestamps if player is playing
      if (this.$refs.audioPlayer?.isPlaying) return

      if (this.$refs.audioPlayer.isLocalPlayMethod) {
        const localMediaProgress = this.getLocalMediaProgressForCurrentSession()
        if (!localMediaProgress) {
          console.error('[AudioPlayerContainer] socket reconnected: Local media progress not found')
          return
        }

        await this.checkSyncServerProgressWithLocalProgress(localMediaProgress)
      }
    },
    /**
     * When device re-gains focus then refresh the timestamps in the audio player
     * if local item is open then fetch the server media progress and update if more recent
     */
    async deviceFocused(hasFocus) {
      if (!this.currentPlaybackSession || !hasFocus) return
      // dont update timestamps if player is playing
      if (this.$refs.audioPlayer?.isPlaying) return

      if (this.$refs.audioPlayer.isLocalPlayMethod) {
        const localMediaProgress = this.getLocalMediaProgressForCurrentSession()
        if (!localMediaProgress) {
          console.error('[AudioPlayerContainer] device visibility: Local media progress not found')
          return
        }

        console.log('[AudioPlayerContainer] device visibility: found local media progress', localMediaProgress.currentTime, 'last time in player is', this.currentTime)
        this.$refs.audioPlayer.currentTime = localMediaProgress.currentTime
        this.$refs.audioPlayer.timeupdate()

        await this.checkSyncServerProgressWithLocalProgress(localMediaProgress)
      } else {
        // server item so fetch server media progress and update player time
        console.log('[AudioPlayerContainer] device visibility: checking server media progress for server media item open in player')
        const data = await this.getServerMediaProgressForCurrentSession()
        if (!data) return
        if (!this.$refs.audioPlayer?.isPlaying) {
          console.log('[AudioPlayerContainer] device visibility: got server media progress', data.currentTime, 'last time in player is', this.currentTime)
          // Only seek if the difference is greater than 1 second
          if (Math.abs(data.currentTime - this.currentTime) > 1) {
            // Use seek() so the native audio player's current session is updated
            this.$refs.audioPlayer.seek(data.currentTime)
          }
        }
      }
    }
  },
  async mounted() {
    this.$store.dispatch('playerQueue/load').then(() => {
      this.scheduleImplicitNextUpdate()
      this.syncNativePlaybackQueueItems()
    })

    this.onLocalMediaProgressUpdateListener = await AbsAudioPlayer.addListener('onLocalMediaProgressUpdate', this.onLocalMediaProgressUpdate)
    this.onSleepTimerEndedListener = await AbsAudioPlayer.addListener('onSleepTimerEnded', this.onSleepTimerEnded)
    this.onSleepTimerSetListener = await AbsAudioPlayer.addListener('onSleepTimerSet', this.onSleepTimerSet)
    this.onMediaPlayerChangedListener = await AbsAudioPlayer.addListener('onMediaPlayerChanged', this.onMediaPlayerChanged)

    this.playbackSpeed = this.$store.getters['user/getUserSetting']('playbackRate')
    console.log(`[AudioPlayerContainer] Init Playback Speed: ${this.playbackSpeed}`)

    this.$eventBus.$on('abs-ui-ready', this.onReady)
    this.$eventBus.$on('play-item', this.playLibraryItem)
    this.$eventBus.$on('pause-item', this.pauseItem)
    this.$eventBus.$on('close-stream', this.closeStreamOnly)
    this.$eventBus.$on('cast-local-item', this.castLocalItem)
    this.$eventBus.$on('user-settings', this.settingsUpdated)
    this.$eventBus.$on('playback-time-update', this.playbackTimeUpdate)
    this.$eventBus.$on('device-focus-update', this.deviceFocused)
    this.$eventBus.$on('socket-reconnected', this.socketReconnected)
  },
  beforeDestroy() {
    if (this.implicitNextUpdateTimeout) clearTimeout(this.implicitNextUpdateTimeout)
    this.implicitNextUpdateToken++
    this.onLocalMediaProgressUpdateListener?.remove()
    this.onSleepTimerEndedListener?.remove()
    this.onSleepTimerSetListener?.remove()
    this.onMediaPlayerChangedListener?.remove()

    this.$eventBus.$off('abs-ui-ready', this.onReady)
    this.$eventBus.$off('play-item', this.playLibraryItem)
    this.$eventBus.$off('pause-item', this.pauseItem)
    this.$eventBus.$off('close-stream', this.closeStreamOnly)
    this.$eventBus.$off('cast-local-item', this.castLocalItem)
    this.$eventBus.$off('user-settings', this.settingsUpdated)
    this.$eventBus.$off('playback-time-update', this.playbackTimeUpdate)
    this.$eventBus.$off('device-focus-update', this.deviceFocused)
    this.$eventBus.$off('socket-reconnected', this.socketReconnected)
  }
}
</script>
