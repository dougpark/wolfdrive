<script setup lang="ts">
import { onMounted, watch } from 'vue'
import { useRoute } from 'vue-router'
import { useTheme } from './composables/useTheme'
import AppLayout from '@/components/layout/AppLayout.vue'
import MiniMusicPlayer from '@/components/common/MiniMusicPlayer.vue'
import { provideMusicPlayer } from '@/composables/useMusicPlayer'

const { initTheme } = useTheme()
const route = useRoute()
provideMusicPlayer()

// Library browse views keep their search/filter/scroll state when navigating
// away (e.g. to the music player) and back, instead of remounting from scratch.
const KEEP_ALIVE_VIEWS = [
  'FilesView',
  'CategoryView',
  'ResearchView',
]

function initRouteTheme() {
  initTheme(route.meta.theme === 'dark' ? 'dark' : undefined)
}

onMounted(initRouteTheme)
watch(() => route.meta.theme, initRouteTheme)
</script>
<template>
  <router-view v-if="route.meta.standalone" />
  <AppLayout v-else>
    <router-view v-slot="{ Component }">
      <keep-alive :include="KEEP_ALIVE_VIEWS">
        <component :is="Component" />
      </keep-alive>
    </router-view>
  </AppLayout>
  <MiniMusicPlayer v-if="!route.meta.standalone" />
</template>