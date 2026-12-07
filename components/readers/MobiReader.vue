<template>
  <div class="mobi-ebook-viewer w-full relative">
    <div class="absolute overflow-hidden left-0 top-0 w-screen max-w-screen m-auto z-10 border border-black border-opacity-20 shadow-md bg-white">
      <iframe ref="mobiFrame" title="html-viewer" class="w-full overflow-hidden"> Loading </iframe>
    </div>
  </div>
</template>

<script>
import MobiParser from '@/assets/ebooks/mobi.js'
import HtmlParser from '@/assets/ebooks/htmlParser.js'
import defaultCss from '@/assets/ebooks/basic.js'

export default {
  props: {
    url: String,
    libraryItem: {
      type: Object,
      default: () => {}
    }
  },
  data() {
    return {
      chapters: []
    }
  },
  computed: {},
  created() {
    this.searchHitElements = new Map()
    this.activeSearchHitElement = null
    this.initPromise = null
  },
  methods: {
    addHtmlCss() {
      let iframe = this.$refs.mobiFrame
      if (!iframe) return
      let doc = iframe.contentDocument
      if (!doc) return
      let style = doc.createElement('style')
      style.id = 'default-style'
      style.textContent = defaultCss
      doc.head.appendChild(style)
    },
    handleIFrameHeight(iFrame) {
      const isElement = (obj) => !!(obj && obj.nodeType === 1)

      var body = iFrame.contentWindow.document.body,
        html = iFrame.contentWindow.document.documentElement
      iFrame.height = Math.max(body.scrollHeight, body.offsetHeight, html.clientHeight, html.scrollHeight, html.offsetHeight) * 2

      setTimeout(() => {
        let lastchild = body.lastElementChild
        let lastEle = body.lastChild

        let itemAs = body.querySelectorAll('a')
        let itemPs = body.querySelectorAll('p')
        let lastItemA = itemAs[itemAs.length - 1]
        let lastItemP = itemPs[itemPs.length - 1]
        let lastItem
        if (isElement(lastItemA) && isElement(lastItemP)) {
          if (lastItemA.clientHeight + lastItemA.offsetTop > lastItemP.clientHeight + lastItemP.offsetTop) {
            lastItem = lastItemA
          } else {
            lastItem = lastItemP
          }
        }

        if (!lastchild && !lastItem && !lastEle) return
        if (lastEle.nodeType === 3 && !lastchild && !lastItem) return

        let nodeHeight = 0
        if (lastEle.nodeType === 3 && document.createRange) {
          let range = document.createRange()
          range.selectNodeContents(lastEle)
          if (range.getBoundingClientRect) {
            let rect = range.getBoundingClientRect()
            if (rect) {
              nodeHeight = rect.bottom - rect.top
            }
          }
        }
        var lastChildHeight = isElement(lastchild) ? lastchild.clientHeight + lastchild.offsetTop : 0
        var lastEleHeight = isElement(lastEle) ? lastEle.clientHeight + lastEle.offsetTop : 0
        var lastItemHeight = isElement(lastItem) ? lastItem.clientHeight + lastItem.offsetTop : 0
        iFrame.height = Math.max(lastChildHeight, lastEleHeight, lastItemHeight) + 100 + nodeHeight
      }, 500)
    },
    getIframeDocument() {
      return this.$refs.mobiFrame?.contentDocument || null
    },
    scrollElementIntoView(element) {
      const iframe = this.$refs.mobiFrame
      if (!iframe || !element) return

      const rect = element.getBoundingClientRect()
      const iframeScrollTop = iframe.contentWindow?.scrollY || 0
      const targetTop = rect.top + iframeScrollTop
      const centeredTop = Math.max(0, targetTop - this.$el.clientHeight * 0.35)
      this.$el.scrollTo({
        top: centeredTop,
        behavior: 'smooth'
      })
    },
    goToChapter(href) {
      const doc = this.getIframeDocument()
      if (!doc || !href) return

      const elementId = String(href).startsWith('#') ? String(href).slice(1) : String(href)
      const element = doc.getElementById(elementId)
      if (element) {
        this.scrollElementIntoView(element)
      }
    },
    makeSearchExcerpt(text, position, queryLength) {
      const limit = 150
      if (text.length < limit) return text

      const excerpt = text.substring(Math.max(0, position - limit / 2), position + queryLength + limit / 2)
      return `...${excerpt}...`
    },
    /**
     * Searches the rendered MOBI/AZW3 HTML and marks every match in the iframe.
     * @param {string} query - Text to search for
     * @returns {Promise<Array<{id: string, excerpt: string}>>} Search results
     */
    async searchBook(query) {
      if (this.initPromise) {
        await this.initPromise
      }

      const doc = this.getIframeDocument()
      if (!doc?.body) return []

      this.clearSearch()

      const textNodes = []
      const treeWalker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT)
      let node
      while ((node = treeWalker.nextNode())) {
        if (!node.nodeValue?.trim()) continue
        if (node.parentElement?.closest('script,style')) continue
        textNodes.push(node)
      }

      const normalizedQuery = query.toLowerCase()
      const searchResults = []

      for (const textNode of textNodes) {
        let currentNode = textNode

        while (currentNode?.nodeValue) {
          const position = currentNode.nodeValue.toLowerCase().indexOf(normalizedQuery)
          if (position === -1) break

          const sourceText = currentNode.nodeValue
          const matchNode = currentNode.splitText(position)
          const afterMatchNode = matchNode.splitText(query.length)

          const mark = doc.createElement('mark')
          mark.className = 'abs-mobi-search-hit'
          matchNode.parentNode.insertBefore(mark, matchNode)
          mark.appendChild(matchNode)

          const id = `mobi-search-${searchResults.length}`
          this.searchHitElements.set(id, mark)
          searchResults.push({
            id,
            excerpt: this.makeSearchExcerpt(sourceText, position, query.length)
          })

          currentNode = afterMatchNode
        }
      }

      return searchResults
    },
    /**
     * Activates and scrolls to a previously created MOBI search mark.
     * @param {{id: string}} searchResult - Search result returned by searchBook
     */
    goToSearchMatch(searchResult) {
      const mark = this.searchHitElements.get(searchResult?.id)
      if (!mark?.isConnected) return

      if (this.activeSearchHitElement?.isConnected) {
        this.activeSearchHitElement.classList.remove('active')
      }

      mark.classList.add('active')
      this.activeSearchHitElement = mark
      this.scrollElementIntoView(mark)
    },
    clearSearch() {
      const doc = this.getIframeDocument()
      if (!doc) {
        this.searchHitElements.clear()
        this.activeSearchHitElement = null
        return
      }

      doc.querySelectorAll('mark.abs-mobi-search-hit').forEach((mark) => {
        const parent = mark.parentNode
        if (!parent) return

        while (mark.firstChild) {
          parent.insertBefore(mark.firstChild, mark)
        }
        parent.removeChild(mark)
        parent.normalize()
      })

      this.searchHitElements.clear()
      this.activeSearchHitElement = null
    },
    async initMobi() {
      // Fetch mobi file as blob
      // TODO: Handle JWT auth refresh
      var buff = await this.$axios.$get(this.url, {
        responseType: 'blob'
      })

      const file_content = await new Promise((resolve, reject) => {
        var reader = new FileReader()
        reader.onload = (event) => resolve(event.target.result)
        reader.onerror = reject
        reader.readAsArrayBuffer(buff)
      })

      let mobiFile = new MobiParser(file_content)

      let content = await mobiFile.render()
      let htmlParser = new HtmlParser(new DOMParser().parseFromString(content.outerHTML, 'text/html'))
      var anchoredDoc = htmlParser.getAnchoredDoc()
      this.chapters = htmlParser.getContentList()

      let iFrame = this.$refs.mobiFrame
      iFrame.contentDocument.body.innerHTML = anchoredDoc.documentElement.outerHTML

      // Add css
      let style = iFrame.contentDocument.createElement('style')
      style.id = 'default-style'
      style.textContent = `${defaultCss}\nmark.abs-mobi-search-hit { background: rgba(250, 204, 21, 0.35); color: inherit; padding: 0; }\nmark.abs-mobi-search-hit.active { background: rgba(249, 115, 22, 0.75); color: #000; }`
      iFrame.contentDocument.head.appendChild(style)

      this.handleIFrameHeight(iFrame)
    }
  },
  mounted() {
    this.initPromise = this.initMobi()
  }
}
</script>

<style>
.mobi-ebook-viewer {
  height: calc(100% - 32px);
  max-height: calc(100% - 32px);
  overflow-x: hidden;
  overflow-y: auto;
}
.reader-player-open .mobi-ebook-viewer {
  height: calc(100% - 132px);
  max-height: calc(100% - 132px);
  overflow-x: hidden;
  overflow-y: auto;
}
</style>
