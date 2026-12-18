import { createRouter, createWebHistory } from 'vue-router'
import FilesView from '../views/FilesView.vue'
import CategoryView from '../views/CategoryView.vue'
import CategoriesView from '../views/CategoriesView.vue'
import SwatchesView from '../views/SwatchesView.vue'
import SettingsView from '../views/SettingsView.vue'
import AboutView from '../views/AboutView.vue'
import PreviewView from '../views/PreviewView.vue'
import TagsView from '../views/TagsView.vue'
import ProjectsView from '../views/ProjectsView.vue'
import ProjectView from '../views/ProjectView.vue'
import MusicPlayerView from '../views/MusicPlayerView.vue'
import CompleteAlbumsView from '../views/CompleteAlbumsView.vue'
import CdCheckerView from '../views/CdCheckerView.vue'
import InboxView from '../views/InboxView.vue'
import BookmarksView from '../views/BookmarksView.vue'
import PlaylistsView from '../views/PlaylistsView.vue'
import PlaylistDetailView from '../views/PlaylistDetailView.vue'
import ResearchView from '../views/ResearchView.vue'
import StatusView from '../views/StatusView.vue'
import DashboardView from '../views/DashboardView.vue'
import GenealogyView from '../views/GenealogyView.vue'
import VoiceStoriesView from '../views/VoiceStoriesView.vue'
import ShareView from '../views/ShareView.vue'
import HomeView from '../views/HomeView.vue'
import HomepageManagerView from '../views/HomepageManagerView.vue'

export const router = createRouter({
    history: createWebHistory(),
    routes: [
        { path: '/', name: 'home', component: HomeView, meta: { standalone: true } },
        { path: '/files', component: FilesView },
        { path: '/categories', component: CategoriesView },
        { path: '/categories/:slug', component: CategoryView },
        { path: '/playlists', component: PlaylistsView },
        { path: '/playlists/:id', component: PlaylistDetailView },
        { path: '/music/now-playing', name: 'music-now-playing', component: MusicPlayerView },
        { path: '/music/play/:id', name: 'music-play', component: MusicPlayerView },
        { path: '/music/playlist/:playlistId', name: 'music-playlist', component: MusicPlayerView },
        { path: '/music/complete-albums', name: 'music-complete-albums', component: CompleteAlbumsView },
        { path: '/music/cd-check', name: 'music-cd-check', component: CdCheckerView },
        { path: '/inbox', name: 'inbox', component: InboxView },
        { path: '/bookmarks', name: 'bookmarks', component: BookmarksView },
        { path: '/swatches', component: SwatchesView },
        { path: '/settings', component: SettingsView },
        { path: '/settings/homepage', name: 'homepage-manager', component: HomepageManagerView },
        { path: '/about', component: AboutView },
        { path: '/preview/attachment', component: PreviewView },
        { path: '/preview/:id', component: PreviewView },
        { path: '/tags', component: TagsView },
        { path: '/projects', component: ProjectsView },
        { path: '/projects/:id', component: ProjectView },
        { path: '/research/:id?', component: ResearchView },
        { path: '/genealogy/:tab?', name: 'genealogy', component: GenealogyView },
        { path: '/voice', name: 'voice', component: VoiceStoriesView },
        { path: '/status', component: StatusView },
        { path: '/dashboard', component: DashboardView, meta: { standalone: true, theme: 'dark' } },
        { path: '/share', name: 'share', component: ShareView, meta: { standalone: true } },
        { path: '/share/:slug', name: 'share-session', component: ShareView, meta: { standalone: true } },
    ],
})