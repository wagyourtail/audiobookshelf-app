<template>
  <div class="w-full h-full relative">
    <div v-show="canGoPrev" class="absolute top-0 left-0 h-full w-1/2 hover:opacity-100 opacity-0 z-10 cursor-pointer" @click.stop.prevent="prev" @mousedown.prevent>
      <div class="flex items-center justify-center h-full w-1/2">
        <span class="material-symbols text-5xl text-white cursor-pointer text-opacity-30 hover:text-opacity-90">arrow_back_ios</span>
      </div>
    </div>
    <div v-show="canGoNext" class="absolute top-0 right-0 h-full w-1/2 hover:opacity-100 opacity-0 z-10 cursor-pointer" @click.stop.prevent="next" @mousedown.prevent>
      <div class="flex items-center justify-center h-full w-1/2 ml-auto">
        <span class="material-symbols text-5xl text-white cursor-pointer text-opacity-30 hover:text-opacity-90">arrow_forward_ios</span>
      </div>
    </div>

    <div class="h-full flex items-center justify-center">
      <div :style="{ width: pdfWidth + 'px', height: pdfHeight + 'px' }" class="w-full h-full overflow-auto relative">
        <div v-if="loadedRatio > 0 && loadedRatio < 1" style="background-color: green; color: white; text-align: center" :style="{ width: loadedRatio * 100 + '%' }">{{ Math.floor(loadedRatio * 100) }}%</div>
        <pdf v-if="pdfDocInitParams" ref="pdf" class="m-auto z-10 border border-black border-opacity-20 shadow-md bg-white" :src="pdfDocInitParams" :page="page" :rotate="rotate" @progress="loadedRatio = $event" @error="error" @num-pages="numPagesLoaded" @link-clicked="page = $event" @loaded="loadedEvt" @page-loaded="pageLoadedEvt"></pdf>
        <div ref="textLayer" class="abs-pdf-text-layer" :class="{ active: hasActivePdfSearch }" />
      </div>
    </div>

    <div class="fixed left-0 h-8 w-full bg-bg px-4 flex items-center text-fg-muted" :style="{ bottom: isPlayerOpen ? '120px' : '0px' }">
      <div class="flex-grow" />
      <p class="text-xs">{{ page }} / {{ numPages }}</p>
    </div>
  </div>
</template>

<script>
import pdf from '@teckel/vue-pdf'
import { renderTextLayer } from 'pdfjs-dist/es5/build/pdf.js'

export default {
  components: {
    pdf
  },
  props: {
    url: String,
    libraryItem: {
      type: Object,
      default: () => {}
    },
    isLocal: Boolean,
    keepProgress: Boolean
  },
  data() {
    return {
      rotate: 0,
      loadedRatio: 0,
      page: 1,
      numPages: 0,
      windowWidth: 0,
      windowHeight: 0,
      pdfDocInitParams: null,
      isRefreshing: false,
      activeSearchMatch: null
    }
  },
  created() {
    this.pdfDocument = null
    this.pdfLoadingTask = null
    this.pdfPageCache = new Map()
    this.pdfTextContentCache = new Map()
    this.activeTextLayerTask = null
    this.textLayerRenderId = 0
  },
  computed: {
    userToken() {
      return this.$store.getters['user/getToken']
    },
    localLibraryItem() {
      if (this.isLocal) return this.libraryItem
      return this.libraryItem.localLibraryItem || null
    },
    localLibraryItemId() {
      return this.localLibraryItem?.id
    },
    serverLibraryItemId() {
      if (!this.isLocal) return this.libraryItem.id
      // Check if local library item is connected to the current server
      if (!this.libraryItem.serverAddress || !this.libraryItem.libraryItemId) return null
      if (this.$store.getters['user/getServerAddress'] === this.libraryItem.serverAddress) {
        return this.libraryItem.libraryItemId
      }
      return null
    },
    pdfWidth() {
      if (this.windowWidth > this.windowHeight) {
        // Landscape
        return this.windowHeight * 0.6
      } else {
        // Portrait
        return this.windowWidth
      }
    },
    pdfHeight() {
      return this.pdfWidth * 1.667
    },
    canGoNext() {
      return this.page < this.numPages
    },
    canGoPrev() {
      return this.page > 1
    },
    userItemProgress() {
      if (this.isLocal) return this.localItemProgress
      return this.serverItemProgress
    },
    localItemProgress() {
      return this.$store.getters['globals/getLocalMediaProgressById'](this.localLibraryItemId)
    },
    serverItemProgress() {
      return this.$store.getters['user/getUserMediaProgress'](this.serverLibraryItemId)
    },
    savedPage() {
      if (!this.keepProgress) return 0

      // Validate ebookLocation is a number
      if (!this.userItemProgress?.ebookLocation || isNaN(this.userItemProgress.ebookLocation)) return 0
      return Number(this.userItemProgress.ebookLocation)
    },
    hasActivePdfSearch() {
      return !!this.activeSearchMatch
    },
    isPlayerOpen() {
      return this.$store.getters['getIsPlayerOpen']
    },
    ebookUrl() {
      const serverAddress = this.$store.getters['user/getServerAddress']
      return this.isLocal ? this.url : `${serverAddress}${this.url}`
    }
  },
  methods: {
    makeSearchExcerpt(text, position, queryLength) {
      const limit = 150
      if (text.length < limit) return text

      const excerpt = text.substring(Math.max(0, position - limit / 2), position + queryLength + limit / 2)
      return `...${excerpt}...`
    },
    async getPdfDocument() {
      if (this.pdfDocument) return this.pdfDocument
      if (!this.pdfLoadingTask) return null

      this.pdfDocument = await this.pdfLoadingTask.promise
      return this.pdfDocument
    },
    /**
     * Searches extracted PDF text page by page.
     * @param {string} query - Text to search for
     * @returns {Promise<Array<{id: string, page: number, start: number, end: number, excerpt: string}>>} Search results
     */
    async searchBook(query) {
      const pdfDocument = await this.getPdfDocument()
      if (!pdfDocument) return []

      this.clearSearch()

      const normalizedQuery = query.toLowerCase()
      const searchResults = []

      for (let pageNumber = 1; pageNumber <= pdfDocument.numPages; pageNumber++) {
        try {
          const pdfPage = await pdfDocument.getPage(pageNumber)
          const textContent = await pdfPage.getTextContent()
          const textContentItemsStr = textContent.items.map((item) => item.str || '')
          const pageText = textContentItemsStr.join('')
          const normalizedPageText = pageText.toLowerCase()

          this.pdfPageCache.set(pageNumber, pdfPage)
          this.pdfTextContentCache.set(pageNumber, textContent)

          let position = normalizedPageText.indexOf(normalizedQuery)
          while (position !== -1) {
            const end = position + query.length
            searchResults.push({
              id: `pdf-search-${pageNumber}-${searchResults.length}`,
              page: pageNumber,
              start: position,
              end,
              excerpt: this.makeSearchExcerpt(pageText, position, query.length)
            })
            position = normalizedPageText.indexOf(normalizedQuery, end)
          }
        } catch (error) {
          console.error('PdfReader.searchBook page failed:', pageNumber, error)
        }
      }

      return searchResults
    },
    /**
     * Navigates to a PDF search result. The text layer is rendered after the page loads.
     * @param {{page: number}} searchResult - Search result returned by searchBook
     */
    async goToSearchMatch(searchResult) {
      if (!searchResult?.page) return

      this.activeSearchMatch = searchResult
      if (this.page !== searchResult.page) {
        this.page = searchResult.page
        this.updateProgress()
        return
      }

      await this.renderActiveSearchMatch()
    },
    async pageLoadedEvt() {
      if (!this.activeSearchMatch) return
      if (this.activeSearchMatch.page !== this.page) {
        this.clearTextLayer()
        return
      }

      await this.renderActiveSearchMatch()
    },
    getMatchTextPositions(searchResult, textContentItemsStr) {
      let begin = null
      let end = null
      let textPosition = 0

      for (let index = 0; index < textContentItemsStr.length; index++) {
        const itemLength = textContentItemsStr[index].length
        const nextTextPosition = textPosition + itemLength

        if (!begin && searchResult.start < nextTextPosition) {
          begin = {
            divIdx: index,
            offset: searchResult.start - textPosition
          }
        }
        if (!end && searchResult.end <= nextTextPosition) {
          end = {
            divIdx: index,
            offset: searchResult.end - textPosition
          }
        }
        if (begin && end) return { begin, end }

        textPosition = nextTextPosition
      }

      return null
    },
    appendTextToDiv(div, text, className) {
      if (!text) return

      const textNode = div.ownerDocument.createTextNode(text)
      if (!className) {
        div.appendChild(textNode)
        return
      }

      const highlight = div.ownerDocument.createElement('span')
      highlight.className = className
      highlight.appendChild(textNode)
      div.appendChild(highlight)
    },
    highlightTextMatch(searchResult, textDivs, textContentItemsStr) {
      const positions = this.getMatchTextPositions(searchResult, textContentItemsStr)
      if (!positions) return

      const { begin, end } = positions
      const beginDiv = textDivs[begin.divIdx]
      const endDiv = textDivs[end.divIdx]
      if (!beginDiv || !endDiv) return

      if (begin.divIdx === end.divIdx) {
        const text = textContentItemsStr[begin.divIdx]
        beginDiv.textContent = ''
        this.appendTextToDiv(beginDiv, text.substring(0, begin.offset))
        this.appendTextToDiv(beginDiv, text.substring(begin.offset, end.offset), 'highlight selected')
        this.appendTextToDiv(beginDiv, text.substring(end.offset))
        return
      }

      const beginText = textContentItemsStr[begin.divIdx]
      beginDiv.textContent = ''
      this.appendTextToDiv(beginDiv, beginText.substring(0, begin.offset))
      this.appendTextToDiv(beginDiv, beginText.substring(begin.offset), 'highlight begin selected')

      for (let index = begin.divIdx + 1; index < end.divIdx; index++) {
        const middleDiv = textDivs[index]
        if (!middleDiv) continue
        middleDiv.textContent = ''
        this.appendTextToDiv(middleDiv, textContentItemsStr[index], 'highlight middle selected')
      }

      const endText = textContentItemsStr[end.divIdx]
      endDiv.textContent = ''
      this.appendTextToDiv(endDiv, endText.substring(0, end.offset), 'highlight end selected')
      this.appendTextToDiv(endDiv, endText.substring(end.offset))
    },
    async renderActiveSearchMatch() {
      const searchResult = this.activeSearchMatch
      if (!searchResult || searchResult.page !== this.page) return

      const renderId = ++this.textLayerRenderId
      const container = this.$refs.textLayer
      const canvas = this.$refs.pdf?.$refs?.canvas
      const pdfDocument = await this.getPdfDocument()
      if (!container || !canvas || !pdfDocument) return

      try {
        let pdfPage = this.pdfPageCache.get(searchResult.page)
        if (!pdfPage) {
          pdfPage = await pdfDocument.getPage(searchResult.page)
          this.pdfPageCache.set(searchResult.page, pdfPage)
        }

        let textContent = this.pdfTextContentCache.get(searchResult.page)
        if (!textContent) {
          textContent = await pdfPage.getTextContent()
          this.pdfTextContentCache.set(searchResult.page, textContent)
        }

        if (renderId !== this.textLayerRenderId) return

        this.activeTextLayerTask?.cancel()
        container.innerHTML = ''

        const rotation = (pdfPage.rotate || 0) + (this.rotate || 0)
        const unscaledViewport = pdfPage.getViewport({ scale: 1, rotation })
        if (!unscaledViewport.width || !canvas.offsetWidth) return

        const cssScale = canvas.offsetWidth / unscaledViewport.width
        const viewport = pdfPage.getViewport({ scale: cssScale, rotation })
        container.style.width = `${viewport.width}px`
        container.style.height = `${viewport.height}px`

        const textDivs = []
        const textContentItemsStr = []
        this.activeTextLayerTask = renderTextLayer({
          textContent,
          container,
          viewport,
          textDivs,
          textContentItemsStr
        })
        await this.activeTextLayerTask.promise

        if (renderId !== this.textLayerRenderId) return
        this.highlightTextMatch(searchResult, textDivs, textContentItemsStr)
      } catch (error) {
        if (renderId === this.textLayerRenderId) {
          console.error('PdfReader.renderActiveSearchMatch failed:', error)
        }
      }
    },
    clearTextLayer() {
      this.textLayerRenderId++
      this.activeTextLayerTask?.cancel()
      this.activeTextLayerTask = null
      if (this.$refs.textLayer) {
        this.$refs.textLayer.innerHTML = ''
      }
    },
    clearSearch() {
      this.activeSearchMatch = null
      this.pdfPageCache.clear()
      this.pdfTextContentCache.clear()
      this.clearTextLayer()
    },
    async updateProgress() {
      if (!this.keepProgress) return

      if (!this.numPages) {
        console.error('Num pages not loaded')
        return
      }

      const payload = {
        ebookLocation: String(this.page),
        ebookProgress: Math.max(0, Math.min(1, (Number(this.page) - 1) / Number(this.numPages)))
      }

      // Update local item
      if (this.localLibraryItemId) {
        const localPayload = {
          localLibraryItemId: this.localLibraryItemId,
          ...payload
        }
        const localResponse = await this.$db.updateLocalEbookProgress(localPayload)
        if (localResponse.localMediaProgress) {
          this.$store.commit('globals/updateLocalMediaProgress', localResponse.localMediaProgress)
        }
      }

      // Update server item
      if (this.serverLibraryItemId) {
        this.$nativeHttp.patch(`/api/me/progress/${this.serverLibraryItemId}`, payload).catch((error) => {
          console.error('PdfReader.updateProgress failed:', error)
        })
      }
    },
    loadedEvt() {
      if (this.savedPage && this.savedPage > 0 && this.savedPage <= this.numPages) {
        this.page = this.savedPage
      }
    },
    numPagesLoaded(e) {
      if (!e) return

      this.numPages = e
    },
    prev() {
      if (this.page <= 1) return
      this.page--
      this.updateProgress()
    },
    next() {
      if (this.page >= this.numPages) return
      this.page++
      this.updateProgress()
    },
    async handleRefreshFailure() {
      try {
        console.log('[PdfReader] Handling refresh failure - logging out user')

        const serverConnectionConfigId = this.$store.getters['user/getServerConnectionConfigId']

        // Clear store
        await this.$store.dispatch('user/logout')

        if (serverConnectionConfigId) {
          // Clear refresh token for server connection config
          await this.$db.clearRefreshToken(serverConnectionConfigId)
        }

        if (window.location.pathname !== '/connect') {
          window.location.href = '/connect?error=refreshTokenFailed&serverConnectionConfigId=' + serverConnectionConfigId
        }
      } catch (error) {
        console.error('[PdfReader] Failed to handle refresh failure:', error)
      }
    },
    async refreshToken() {
      if (this.isRefreshing) return
      this.isRefreshing = true
      // Cannot use axios with this pdf reader so we need to handle the refresh separately
      // Should work on migrating to a different pdf reader in the future
      const newAccessToken = await this.$store.dispatch('user/refreshToken').catch((error) => {
        console.error('Failed to refresh token', error)
        return null
      })
      if (!newAccessToken) {
        this.handleRefreshFailure()
        return
      }

      // Force Vue to re-render the PDF component by creating a new object
      this.pdfDocInitParams = this.createPdfLoadingTask()
      this.isRefreshing = false
    },
    async error(err) {
      if (err && err.status === 401) {
        console.log('Received 401 error, refreshing token')
        await this.refreshToken()
        return
      }
      console.error(err)
    },
    screenOrientationChange() {
      this.windowWidth = window.innerWidth
      this.windowHeight = window.innerHeight
    },
    createPdfLoadingTask() {
      this.loadedRatio = 0
      this.pdfDocument = null

      const loadingTask = pdf.createLoadingTask(
        {
          url: this.ebookUrl,
          httpHeaders: {
            Authorization: `Bearer ${this.userToken}`
          }
        },
        {
          onProgress: (status) => {
            if (!status.total) return
            this.loadedRatio = Math.min(status.loaded / status.total, 1)
          }
        }
      )

      this.pdfLoadingTask = loadingTask
      loadingTask.promise
        .then((pdfDocument) => {
          if (this.pdfLoadingTask === loadingTask) {
            this.pdfDocument = pdfDocument
          }
        })
        .catch(() => {})

      return loadingTask
    },
    init() {
      this.pdfDocInitParams = this.createPdfLoadingTask()
    }
  },
  mounted() {
    this.windowWidth = window.innerWidth
    this.windowHeight = window.innerHeight

    if (screen.orientation) {
      // Not available on ios
      screen.orientation.addEventListener('change', this.screenOrientationChange)
    } else {
      document.addEventListener('orientationchange', this.screenOrientationChange)
    }
    window.addEventListener('resize', this.screenOrientationChange)

    this.init()
  },
  beforeDestroy() {
    if (screen.orientation) {
      // Not available on ios
      screen.orientation.removeEventListener('change', this.screenOrientationChange)
    } else {
      document.removeEventListener('orientationchange', this.screenOrientationChange)
    }
    window.removeEventListener('resize', this.screenOrientationChange)
  }
}
</script>

<style>
.abs-pdf-text-layer {
  position: absolute;
  top: 0;
  left: 0;
  z-index: 20;
  display: none;
  overflow: hidden;
  line-height: 1;
  text-align: initial;
  text-size-adjust: none;
  forced-color-adjust: none;
  transform-origin: 0 0;
  caret-color: transparent;
  pointer-events: none;
}

.abs-pdf-text-layer.active {
  display: block;
}

.abs-pdf-text-layer > span {
  position: absolute;
  color: transparent;
  white-space: pre;
  cursor: text;
  transform-origin: 0 0;
}

.abs-pdf-text-layer .highlight {
  padding: 1px;
  margin: -1px;
  border-radius: 2px;
  background-color: rgba(250, 204, 21, 0.35);
}

.abs-pdf-text-layer .highlight.selected {
  background-color: rgba(249, 115, 22, 0.55);
}
</style>
