<template>
  <modals-modal v-model="show" :width="440" max-width="95%" height="100%">
    <template #outer>
      <div class="absolute top-10 left-4 z-40 pt-1" style="max-width: 80%">
        <p class="text-white text-lg truncate">{{ $strings.LabelPlaybackQueue }}</p>
      </div>
    </template>

    <div class="w-full h-full overflow-hidden absolute top-0 left-0 flex items-center justify-center" @click="show = false">
      <div class="w-full overflow-x-hidden overflow-y-auto bg-secondary rounded-lg border border-fg/20" style="max-height: 75%" @click.stop>
        <div class="sticky top-0 z-10 bg-secondary flex items-center justify-between px-4 py-3 border-b border-fg/10">
          <p class="text-fg-muted text-sm">{{ $strings.LabelPlaybackQueue }}</p>
          <button v-if="items.length" type="button" class="text-sm text-fg-muted underline" @click="$emit('clear')">{{ $strings.LabelClearQueue }}</button>
        </div>

        <div v-if="!items.length && !implicitItems.length" class="flex h-36 items-center justify-center px-6 text-center">
          <p class="text-fg-muted">{{ $strings.MessagePlaybackQueueEmpty }}</p>
        </div>

        <ul v-else class="w-full divide-y divide-fg/10">
          <li v-for="(item, index) in items" :key="item.id" class="flex items-center gap-3 px-3 py-3">
            <covers-book-cover :library-item="item.libraryItem" :download-cover="downloadCover(item)" :width="48" :book-cover-aspect-ratio="bookCoverAspectRatio" raw no-bg />
            <div class="min-w-0 flex-grow">
              <div class="flex items-center gap-2">
                <p class="min-w-0 truncate text-sm text-fg">{{ item.title }}</p>
                <span v-if="index === 0" class="shrink-0 rounded-sm border border-fg/20 px-1 text-[10px] uppercase tracking-wide text-fg-muted">{{ $strings.LabelUpNext }}</span>
              </div>
              <p class="truncate text-xs text-fg-muted">{{ item.authorName }}</p>
            </div>
            <div class="flex items-center text-fg-muted">
              <button type="button" class="flex h-8 w-8 items-center justify-center" :disabled="index === 0" :class="{ 'opacity-20': index === 0 }" :aria-label="$strings.LabelMoveUp" @click="$emit('move', { queueItemId: item.id, direction: 'up' })">
                <span class="material-symbols text-xl">arrow_upward</span>
              </button>
              <button type="button" class="flex h-8 w-8 items-center justify-center" :disabled="index === items.length - 1" :class="{ 'opacity-20': index === items.length - 1 }" :aria-label="$strings.LabelMoveDown" @click="$emit('move', { queueItemId: item.id, direction: 'down' })">
                <span class="material-symbols text-xl">arrow_downward</span>
              </button>
              <button type="button" class="flex h-8 w-8 items-center justify-center" :aria-label="$strings.LabelRemoveFromQueue" @click="$emit('remove', item.id)">
                <span class="material-symbols text-xl">close</span>
              </button>
            </div>
          </li>

          <li v-for="(implicitItem, implicitIndex) in visibleImplicitItems" :key="implicitItem.id" class="flex items-center gap-3 px-3 py-3 bg-primary/40">
            <covers-book-cover :library-item="implicitItem.libraryItem" :download-cover="downloadCover(implicitItem)" :width="48" :book-cover-aspect-ratio="bookCoverAspectRatio" raw no-bg />
            <div class="min-w-0 flex-grow">
              <div class="flex items-center gap-2">
                <p class="min-w-0 truncate text-sm text-fg">{{ implicitItem.title }}</p>
                <span v-if="implicitIndex === 0 && !items.length" class="shrink-0 rounded-sm border border-fg/20 px-1 text-[10px] uppercase tracking-wide text-fg-muted">{{ $strings.LabelUpNext }}</span>
                <span class="shrink-0 rounded-sm border border-fg/20 px-1 text-[10px] uppercase tracking-wide text-fg-muted">{{ $strings.LabelAuto }}</span>
              </div>
              <p class="truncate text-xs text-fg-muted">{{ implicitItem.authorName }}</p>
              <p v-if="implicitItem.seriesName" class="truncate text-xs text-fg-muted">{{ implicitItem.seriesName }}<span v-if="implicitItem.seriesSequence"> #{{ implicitItem.seriesSequence }}</span></p>
            </div>
          </li>
        </ul>
      </div>
    </div>
  </modals-modal>
</template>

<script>
import { Capacitor } from '@capacitor/core'

export default {
  props: {
    value: Boolean,
    items: {
      type: Array,
      default: () => []
    },
    implicitItems: {
      type: Array,
      default: () => []
    }
  },
  computed: {
    show: {
      get() {
        return this.value
      },
      set(val) {
        this.$emit('input', val)
      }
    },
    bookCoverAspectRatio() {
      return this.$store.getters['libraries/getBookCoverAspectRatio']
    },
    visibleImplicitItems() {
      return this.implicitItems
    }
  },
  methods: {
    downloadCover(item) {
      if (!item?.coverContentUrl) return null
      return Capacitor.convertFileSrc(item.coverContentUrl)
    }
  }
}
</script>
