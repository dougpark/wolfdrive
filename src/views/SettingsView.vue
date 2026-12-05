<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { useTheme } from '@/composables/useTheme'
import {
  Palette,
  HardDrive,
  Cpu,
  User,
  Sun,
  Moon,
  Monitor,
  Check
} from 'lucide-vue-next'
import { FolderPlus, Trash2, Folder, RefreshCw, KeyRound, Eye, EyeOff, UserPlus, Shield, Pencil, X, Music, Sparkles, Square, ImageOff, Image as ImageIcon, Activity, Network, Globe, Wand2, Search, Upload, Volume2, Mic } from 'lucide-vue-next'
import { FileCode, Save } from 'lucide-vue-next'
import BaseButton from '@/components/ui/BaseButton.vue'
import BaseInput from '@/components/ui/BaseInput.vue'
import ModalShell from '@/components/ModalShell.vue'
import IgnoreReviewModal from '@/components/common/IgnoreReviewModal.vue'
import { useCategories } from '@/composables/useCategories'
import type { CategorySummary } from '@/types/media'

const { selectedTheme, applyTheme, initTheme } = useTheme()
const { allCategories, fetchCategories } = useCategories()

// Category Definitions
type CategoryId = 'theme' | 'storage' | 'music' | 'system' | 'account'

interface Category {
  id: CategoryId
  label: string
  icon: any
  description: string
}

const categories: Category[] = [
  { id: 'theme', label: 'Theme & Appearance', icon: Palette, description: 'Customize visual appearance and dark mode' },
  { id: 'storage', label: 'Storage & Indexing', icon: HardDrive, description: 'Manage local media directories and scans' },
  { id: 'music', label: 'Music', icon: Music, description: 'Radio DJ AI enrichment, embeddings, ReplayGain, and cover art' },
  { id: 'system', label: 'System & Hardware', icon: Cpu, description: 'Ollama model & GPU indexing performance' },
  { id: 'account', label: 'Account & Security', icon: User, description: 'Profile settings and session management' }
]

const activeCategory = ref<CategoryId>('theme')

// Ignore Patterns State
const ignoreText = ref('')
const reviewPatterns = ref<string[] | null>(null)

async function fetchIgnorePatterns() {
  try {
    const res = await fetch('/api/settings/ignore')
    if (!res.ok) throw new Error('Unable to load ignore rules')
    const patterns: string[] = await res.json()
    ignoreText.value = patterns.join('\n')
  } catch (err) {
    console.error('Failed to load ignore patterns', err)
    storageError.value = 'Unable to load ignore rules.'
  }
}

function saveIgnorePatterns() {
  reviewPatterns.value = ignoreText.value
    .split('\n')
    .map((p) => p.trim())
    .filter((p) => p.length > 0)

}

async function ignoreRulesSaved(patterns: string[]) {
  reviewPatterns.value = null
  ignoreText.value = patterns.join('\n')
  await fetchDirectories()
}

// OpenSubsonic Mobile Music API (Multi-User) State
interface SubsonicAccountItem {
  id: string
  userId: string
  username: string
  password: string
  enabled: boolean
  isAdmin: boolean
  isOwner: boolean
  envManaged?: boolean
}

const subsonicAccountsList = ref<SubsonicAccountItem[]>([])
const newSubsonicUsername = ref('')
const newSubsonicPassword = ref('')
const newSubsonicIsAdmin = ref(false)
const newSubsonicLinkOwner = ref(false)
const showNewSubsonicPassword = ref(false)
const creatingSubsonicAccount = ref(false)
const editingSubsonicId = ref<string | null>(null)
const editSubsonicUsername = ref('')
const editSubsonicPassword = ref('')
const editSubsonicEnabled = ref(true)
const editSubsonicIsAdmin = ref(false)
const showEditSubsonicPassword = ref(false)
const deletingSubsonicId = ref<string | null>(null)
const subsonicError = ref('')
const subsonicNotice = ref('')
const serverOrigin = typeof window !== 'undefined' ? window.location.origin : ''

function randomPassword(length = 18) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789'
  const bytes = new Uint8Array(length)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('')
}

async function fetchSubsonicAccounts() {
  try {
    const res = await fetch('/api/settings/opensubsonic/accounts')
    if (!res.ok) return
    subsonicAccountsList.value = await res.json() as SubsonicAccountItem[]
    // Default "Link to main WolfDrive account" on when no owner account exists yet.
    const hasOwnerAccount = subsonicAccountsList.value.some((a) => a.isOwner)
    newSubsonicLinkOwner.value = !hasOwnerAccount
    newSubsonicIsAdmin.value = !hasOwnerAccount
  } catch (err) {
    console.error('Failed to load OpenSubsonic accounts:', err)
  }
}

async function handleCreateSubsonicAccount() {
  const username = newSubsonicUsername.value.trim()
  if (!username || !newSubsonicPassword.value || creatingSubsonicAccount.value) return
  creatingSubsonicAccount.value = true
  subsonicError.value = ''
  subsonicNotice.value = ''
  try {
    const res = await fetch('/api/settings/opensubsonic/accounts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username,
        password: newSubsonicPassword.value,
        enabled: true,
        isAdmin: newSubsonicIsAdmin.value,
        linkToDefaultUser: newSubsonicLinkOwner.value,
      }),
    })
    const data = await res.json().catch(() => ({})) as { error?: string }
    if (!res.ok) {
      subsonicError.value = data.error || 'Failed to create music account.'
      return
    }
    newSubsonicUsername.value = ''
    newSubsonicPassword.value = ''
    showNewSubsonicPassword.value = false
    subsonicNotice.value = `Created OpenSubsonic account "${username}".`
    await fetchSubsonicAccounts()
  } finally {
    creatingSubsonicAccount.value = false
  }
}

function startEditSubsonicAccount(account: SubsonicAccountItem) {
  editingSubsonicId.value = account.id
  editSubsonicUsername.value = account.username
  editSubsonicPassword.value = account.password
  editSubsonicEnabled.value = account.enabled
  editSubsonicIsAdmin.value = account.isAdmin
  showEditSubsonicPassword.value = false
  deletingSubsonicId.value = null
}

async function saveEditSubsonicAccount() {
  if (!editingSubsonicId.value) return
  subsonicError.value = ''
  subsonicNotice.value = ''
  const res = await fetch(`/api/settings/opensubsonic/accounts/${encodeURIComponent(editingSubsonicId.value)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      username: editSubsonicUsername.value.trim(),
      password: editSubsonicPassword.value,
      enabled: editSubsonicEnabled.value,
      isAdmin: editSubsonicIsAdmin.value,
    }),
  })
  const data = await res.json().catch(() => ({})) as { error?: string }
  if (!res.ok) {
    subsonicError.value = data.error || 'Failed to update music account.'
    return
  }
  editingSubsonicId.value = null
  subsonicNotice.value = 'Updated music account.'
  await fetchSubsonicAccounts()
}

async function toggleSubsonicAccountEnabled(account: SubsonicAccountItem) {
  subsonicError.value = ''
  const res = await fetch(`/api/settings/opensubsonic/accounts/${encodeURIComponent(account.id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ enabled: !account.enabled }),
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({})) as { error?: string }
    subsonicError.value = data.error || 'Failed to update account status.'
    return
  }
  await fetchSubsonicAccounts()
}

async function confirmDeleteSubsonicAccount(id: string) {
  subsonicError.value = ''
  subsonicNotice.value = ''
  const res = await fetch(`/api/settings/opensubsonic/accounts/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  })
  if (!res.ok) {
    const data = await res.json().catch(() => ({})) as { error?: string }
    subsonicError.value = data.error || 'Failed to delete music account.'
    return
  }
  deletingSubsonicId.value = null
  subsonicNotice.value = 'Deleted music account.'
  await fetchSubsonicAccounts()
}

// Music AI Enrichment & Library Coverage State (Settings -> Music)
interface MusicLibraryStats {
  totalAudioTracks: number
  scannedTagProfiles: number
  embeddedTracks: number
  tracksWithArt: number
  tracksWithEmbeddedArt?: number
  tracksWithFolderArt?: number
  tracksWithOnlineArt?: number
  tracksWithAiArt?: number
  tracksMissingArt: number
  tracksWithReplayGain: number
  tracksWithGenres: number
  tracksWithMbid: number
  tracksWithAcoustics: number
  uniqueMbArtists: number
  syncedArtists: number
  artistRelationCount: number
  libraryConnectedRelations: number
  tracksWithVocalAnalysis?: number
  vocalTracks?: number
  instrumentalTracks?: number
  tracksWithLyrics?: number
  syncedLyricsTracks?: number
  plainLyricsTracks?: number
  lyricsCheckedTracks?: number
}

interface MusicEnrichJob {
  running: boolean
  mode: 'full' | 'tags_only' | null
  phase: 'idle' | 'scanning_tags' | 'enriching_albums' | 'completed' | 'cancelled' | 'error'
  llmModel: string
  embeddingModel: string
  totalTracks: number
  processedTracks: number
  totalAlbums: number
  processedAlbums: number
  currentAlbum: string | null
  startedAt: string | null
  finishedAt: string | null
  lastError: string | null
}

interface AcousticJob {
  running: boolean
  phase: 'idle' | 'analyzing' | 'completed' | 'cancelled' | 'error'
  totalTracks: number
  processedTracks: number
  failedTracks: number
  currentTrack: string | null
  startedAt: string | null
  finishedAt: string | null
  lastError: string | null
}

interface ReplayGainJob {
  running: boolean
  phase: 'idle' | 'analyzing' | 'computing_albums' | 'completed' | 'cancelled' | 'error'
  totalTracks: number
  processedTracks: number
  failedTracks: number
  albumsUpdated: number
  currentTrack: string | null
  startedAt: string | null
  finishedAt: string | null
  lastError: string | null
}

interface MusicBrainzJob {
  running: boolean
  phase: 'idle' | 'syncing' | 'completed' | 'cancelled' | 'error'
  totalArtists: number
  processedArtists: number
  relationsFound: number
  currentArtist: string | null
  startedAt: string | null
  finishedAt: string | null
  lastError: string | null
}

interface ArtworkStats {
  uniqueBlobs: number
  totalBlobBytes: number
  cachedTracks: number
  cachedAlbums: number
  cachedArtists: number
  cachedPlaylists: number
}

interface ArtworkJob {
  running: boolean
  phase: 'idle' | 'extracting' | 'prewarming' | 'completed' | 'cancelled' | 'error'
  totalTracks: number
  processedTracks: number
  extractedTracks: number
  skippedTracks: number
  missingTracks: number
  uniqueBlobsCreated: number
  thumbnailsWarmed: number
  currentTrack: string | null
  startedAt: string | null
  finishedAt: string | null
  lastError: string | null
}

interface ArtworkLookupStats {
  albumsFound: number
  albumsNotFound: number
  albumsError: number
  artistsFound: number
  artistsNotFound: number
  bySource: {
    coverartarchive: number
    itunes: number
    deezer: number
  }
}

interface ArtworkFetchJob {
  running: boolean
  phase: 'idle' | 'fetching_albums' | 'fetching_artists' | 'completed' | 'cancelled' | 'error'
  totalAlbums: number
  processedAlbums: number
  foundAlbums: number
  notFoundAlbums: number
  failedAlbums: number
  skippedAlbums: number
  totalArtists: number
  processedArtists: number
  foundArtists: number
  bySource: {
    coverartarchive: number
    itunes: number
    deezer: number
  }
  currentItem: string | null
  startedAt: string | null
  finishedAt: string | null
  lastError: string | null
}

interface CoverGenHealth {
  online: boolean
  url: string
  model: string | null
  modelLoaded: boolean
  cudaAvailable: boolean
  gpuName: string | null
  vramTotalMb: number | null
  error: string | null
}

interface AiArtJob {
  running: boolean
  phase: 'idle' | 'generating_prompts' | 'generating_images' | 'completed' | 'cancelled' | 'error'
  llmModel: string
  imageModel: string | null
  totalAlbums: number
  promptsGenerated: number
  imagesGenerated: number
  failedAlbums: number
  currentAlbum: string | null
  startedAt: string | null
  finishedAt: string | null
  lastError: string | null
}

interface VocalAnalyzerHealth {
  online: boolean
  url: string
  model: string | null
  modelsLoaded: boolean
  threshold: number | null
  error: string | null
}

interface VocalJob {
  running: boolean
  phase: 'idle' | 'checking_sidecar' | 'analyzing' | 'completed' | 'cancelled' | 'error'
  totalTracks: number
  processedTracks: number
  failedTracks: number
  vocalCount: number
  instrumentalCount: number
  currentTrack: string | null
  startedAt: string | null
  finishedAt: string | null
  lastError: string | null
}

interface AiArtGalleryItem {
  albumId: string
  artist: string
  album: string
  sampleFileId: string | null
  blobHash: string
  prompt: string
  style: string | null
  llmModel: string | null
  imageModel: string | null
  seed: number | null
  createdAt: string | null
}

interface MissingArtAlbum {
  artist: string
  album: string
  mbReleaseId: string | null
  trackCount: number
  sampleFileId: string
  folder: string
}

const musicStats = ref<MusicLibraryStats | null>(null)
const artworkStats = ref<ArtworkStats | null>(null)
const artworkLookupStats = ref<ArtworkLookupStats | null>(null)
const aiArtCount = ref(0)
const musicJob = ref<MusicEnrichJob | null>(null)
const acousticJob = ref<AcousticJob | null>(null)
const replayGainJob = ref<ReplayGainJob | null>(null)
const mbJob = ref<MusicBrainzJob | null>(null)
const artworkJob = ref<ArtworkJob | null>(null)
const artworkFetchJob = ref<ArtworkFetchJob | null>(null)
const aiArtJob = ref<AiArtJob | null>(null)
const coverGenHealth = ref<CoverGenHealth | null>(null)
const checkingCoverGenHealth = ref(false)
const vocalJob = ref<VocalJob | null>(null)
const vocalHealth = ref<VocalAnalyzerHealth | null>(null)
const checkingVocalHealth = ref(false)
const vocalForce = ref(false)
const musicLlmModel = ref('gemma4:12b')
const musicEmbedModel = ref('bge-m3')
const musicForceReenrich = ref(false)
const acousticForce = ref(false)
const replayGainForce = ref(false)
const mbForce = ref(false)
const artworkForce = ref(false)
const artworkPrewarm = ref(true)
const artworkFetchForce = ref(false)
const artworkFetchIncludeArtists = ref(true)
const aiArtLimit = ref('')
const aiArtForce = ref(false)
const aiArtOverlayText = ref(true)
const aiArtWatermark = ref(true)
const showAiGallery = ref(false)
const aiGalleryQuery = ref('')
const aiGalleryItems = ref<AiArtGalleryItem[]>([])
const aiGalleryTotal = ref(0)
const loadingAiGallery = ref(false)
const busyAiAlbumId = ref<string | null>(null)
const selectedAiArtItem = ref<AiArtGalleryItem | null>(null)
const selectedAiPromptDraft = ref('')
const fetchingSingleAlbumId = ref<string | null>(null)
const musicError = ref('')
const musicNotice = ref('')
const missingArtAlbums = ref<MissingArtAlbum[]>([])
const showMissingArt = ref(false)
const loadingMissingArt = ref(false)
let musicPollTimer: ReturnType<typeof setInterval> | null = null

function stopMusicPolling() {
  if (musicPollTimer) {
    clearInterval(musicPollTimer)
    musicPollTimer = null
  }
}

function startMusicPolling() {
  if (musicPollTimer) return
  musicPollTimer = setInterval(() => {
    void fetchMusicSettings(false)
  }, 2000)
}

async function fetchMusicSettings(syncModelDefaults = true) {
  try {
    const res = await fetch('/api/settings/music')
    if (!res.ok) return
    const data = await res.json() as {
      stats: MusicLibraryStats
      artworkStats?: ArtworkStats
      artworkLookupStats?: ArtworkLookupStats
      aiArtCount?: number
      job: MusicEnrichJob
      acousticJob: AcousticJob
      replayGainJob?: ReplayGainJob
      mbJob: MusicBrainzJob
      artworkJob?: ArtworkJob
      artworkFetchJob?: ArtworkFetchJob
      aiArtJob?: AiArtJob
      vocalJob?: VocalJob
      defaults: { llmModel: string; embeddingModel: string }
    }
    musicStats.value = data.stats
    artworkStats.value = data.artworkStats ?? null
    artworkLookupStats.value = data.artworkLookupStats ?? null
    aiArtCount.value = data.aiArtCount ?? 0
    musicJob.value = data.job
    acousticJob.value = data.acousticJob
    replayGainJob.value = data.replayGainJob ?? null
    mbJob.value = data.mbJob
    artworkJob.value = data.artworkJob ?? null
    artworkFetchJob.value = data.artworkFetchJob ?? null
    aiArtJob.value = data.aiArtJob ?? null
    vocalJob.value = data.vocalJob ?? null
    if (syncModelDefaults) {
      musicLlmModel.value = data.defaults.llmModel || 'gemma4:12b'
      musicEmbedModel.value = data.defaults.embeddingModel || 'bge-m3'
    }
    if (
      data.job.running
      || data.acousticJob?.running
      || data.replayGainJob?.running
      || data.mbJob?.running
      || data.artworkJob?.running
      || data.artworkFetchJob?.running
      || data.aiArtJob?.running
      || data.vocalJob?.running
    ) startMusicPolling()
    else stopMusicPolling()
  } catch (err) {
    console.error('Failed to load music enrichment settings:', err)
  }
}

async function triggerAcousticAnalysis() {
  musicError.value = ''
  musicNotice.value = ''
  try {
    const res = await fetch('/api/settings/music/acoustics', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ force: acousticForce.value }),
    })
    const data = await res.json().catch(() => ({})) as { status?: AcousticJob; error?: string }
    if (!res.ok) {
      musicError.value = data.error || 'Acoustic analysis is already running.'
      return
    }
    if (data.status) acousticJob.value = data.status
    musicNotice.value = 'Started acoustic feature analysis (BPM, Energy, Brightness, Danceability).'
    startMusicPolling()
  } catch (err) {
    musicError.value = err instanceof Error ? err.message : 'Failed to start acoustic analysis'
  }
}

async function cancelAcousticAnalysis() {
  musicError.value = ''
  const res = await fetch('/api/settings/music/acoustics/cancel', { method: 'POST' })
  if (res.ok) {
    const data = await res.json() as { status: AcousticJob }
    acousticJob.value = data.status
    musicNotice.value = 'Stopping acoustic analysis...'
  }
}

async function triggerReplayGainAnalysis() {
  musicError.value = ''
  musicNotice.value = ''
  try {
    const res = await fetch('/api/settings/music/replaygain', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ force: replayGainForce.value }),
    })
    const data = await res.json().catch(() => ({})) as { status?: ReplayGainJob; error?: string }
    if (!res.ok) {
      musicError.value = data.error || 'ReplayGain analysis is already running.'
      return
    }
    if (data.status) replayGainJob.value = data.status
    musicNotice.value = 'Started ReplayGain 2.0 (EBU R128) loudness analysis for tracks and albums.'
    startMusicPolling()
  } catch (err) {
    musicError.value = err instanceof Error ? err.message : 'Failed to start ReplayGain analysis'
  }
}

async function cancelReplayGainAnalysis() {
  musicError.value = ''
  const res = await fetch('/api/settings/music/replaygain/cancel', { method: 'POST' })
  if (res.ok) {
    const data = await res.json() as { status: ReplayGainJob }
    replayGainJob.value = data.status
    musicNotice.value = 'Stopping ReplayGain analysis...'
  }
}

async function checkVocalSidecarHealth() {
  checkingVocalHealth.value = true
  try {
    const res = await fetch('/api/settings/music/vocals/health')
    if (res.ok) {
      vocalHealth.value = await res.json() as VocalAnalyzerHealth
    }
  } finally {
    checkingVocalHealth.value = false
  }
}

async function triggerVocalAnalysis() {
  musicError.value = ''
  musicNotice.value = ''
  try {
    const res = await fetch('/api/settings/music/vocals', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ force: vocalForce.value }),
    })
    const data = await res.json().catch(() => ({})) as { status?: VocalJob; error?: string }
    if (!res.ok) {
      musicError.value = data.error || 'Vocal / instrumental analysis is already running.'
      return
    }
    if (data.status) vocalJob.value = data.status
    musicNotice.value = 'Started Phase 7.1 vocal vs. instrumental classification via Essentia sidecar.'
    startMusicPolling()
  } catch (err) {
    musicError.value = err instanceof Error ? err.message : 'Failed to start vocal / instrumental analysis'
  }
}

async function cancelVocalAnalysis() {
  musicError.value = ''
  const res = await fetch('/api/settings/music/vocals/cancel', { method: 'POST' })
  if (res.ok) {
    const data = await res.json() as { status: VocalJob }
    vocalJob.value = data.status
    musicNotice.value = 'Stopping vocal / instrumental analysis...'
  }
}

async function triggerMusicBrainzSync() {
  musicError.value = ''
  musicNotice.value = ''
  try {
    const res = await fetch('/api/settings/music/musicbrainz', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ force: mbForce.value }),
    })
    const data = await res.json().catch(() => ({})) as { status?: MusicBrainzJob; error?: string }
    if (!res.ok) {
      musicError.value = data.error || 'MusicBrainz artist sync is already running.'
      return
    }
    if (data.status) mbJob.value = data.status
    musicNotice.value = 'Started MusicBrainz artist relationship sync (3s polite rate limit).'
    startMusicPolling()
  } catch (err) {
    musicError.value = err instanceof Error ? err.message : 'Failed to start MusicBrainz sync'
  }
}

async function cancelMusicBrainzSync() {
  musicError.value = ''
  const res = await fetch('/api/settings/music/musicbrainz/cancel', { method: 'POST' })
  if (res.ok) {
    const data = await res.json() as { status: MusicBrainzJob }
    mbJob.value = data.status
    musicNotice.value = 'Stopping MusicBrainz sync...'
  }
}

function formatArtworkBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

async function triggerArtworkExtraction() {
  musicError.value = ''
  musicNotice.value = ''
  try {
    const res = await fetch('/api/settings/music/artwork/extract', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        force: artworkForce.value,
        prewarmThumbnails: artworkPrewarm.value,
      }),
    })
    const data = await res.json().catch(() => ({})) as { status?: ArtworkJob; error?: string }
    if (!res.ok) {
      musicError.value = data.error || 'Artwork extraction is already running.'
      return
    }
    if (data.status) artworkJob.value = data.status
    musicNotice.value = 'Started local artwork extraction & cache warmup.'
    startMusicPolling()
  } catch (err) {
    musicError.value = err instanceof Error ? err.message : 'Failed to start artwork extraction'
  }
}

async function cancelArtworkExtraction() {
  musicError.value = ''
  const res = await fetch('/api/settings/music/artwork/cancel', { method: 'POST' })
  if (res.ok) {
    const data = await res.json() as { status: ArtworkJob }
    artworkJob.value = data.status
    musicNotice.value = 'Stopping artwork extraction...'
  }
}

async function triggerArtworkFetch() {
  musicError.value = ''
  musicNotice.value = ''
  try {
    const res = await fetch('/api/settings/music/artwork/fetch', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        force: artworkFetchForce.value,
        includeArtists: artworkFetchIncludeArtists.value,
        prewarmThumbnails: true,
      }),
    })
    const data = await res.json().catch(() => ({})) as { status?: ArtworkFetchJob; error?: string }
    if (!res.ok) {
      musicError.value = data.error || 'Online artwork fetch is already running.'
      return
    }
    if (data.status) artworkFetchJob.value = data.status
    musicNotice.value = 'Started online artwork search (Cover Art Archive → iTunes → Deezer → MusicBrainz).'
    startMusicPolling()
  } catch (err) {
    musicError.value = err instanceof Error ? err.message : 'Failed to start online artwork fetch'
  }
}

async function cancelArtworkFetch() {
  musicError.value = ''
  const res = await fetch('/api/settings/music/artwork/fetch/cancel', { method: 'POST' })
  if (res.ok) {
    const data = await res.json() as { status: ArtworkFetchJob }
    artworkFetchJob.value = data.status
    musicNotice.value = 'Stopping online artwork fetch...'
  }
}

async function fetchSingleMissingAlbum(item: MissingArtAlbum) {
  musicError.value = ''
  musicNotice.value = ''
  fetchingSingleAlbumId.value = item.sampleFileId
  try {
    const res = await fetch('/api/settings/music/artwork/fetch-album', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sampleFileId: item.sampleFileId }),
    })
    const data = await res.json() as { found?: boolean; source?: string | null; displayName?: string | null }
    if (data.found) {
      musicNotice.value = `Found cover art for ${data.displayName || item.album} via ${data.source}.`
      missingArtAlbums.value = missingArtAlbums.value.filter((a) => a.sampleFileId !== item.sampleFileId)
      await fetchMusicSettings(false)
    } else {
      musicNotice.value = `No online cover art found for ${data.displayName || item.album} (marked for Phase 5.5 AI art).`
      await fetchMusicSettings(false)
    }
  } catch (err) {
    musicError.value = err instanceof Error ? err.message : 'Failed to fetch album art'
  } finally {
    fetchingSingleAlbumId.value = null
  }
}

async function checkCoverGenHealth() {
  checkingCoverGenHealth.value = true
  try {
    const res = await fetch('/api/settings/music/artwork/ai/health')
    if (res.ok) {
      coverGenHealth.value = await res.json() as CoverGenHealth
    }
  } catch {
    coverGenHealth.value = {
      online: false,
      url: '',
      model: null,
      modelLoaded: false,
      cudaAvailable: false,
      gpuName: null,
      vramTotalMb: null,
      error: 'Unable to reach WolfDrive API',
    }
  } finally {
    checkingCoverGenHealth.value = false
  }
}

async function triggerAiArtGeneration() {
  musicError.value = ''
  musicNotice.value = ''
  try {
    const parsedLimit = Number.parseInt(aiArtLimit.value.trim(), 10)
    const res = await fetch('/api/settings/music/artwork/ai/generate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        llmModel: musicLlmModel.value.trim() || 'gemma4:12b',
        force: aiArtForce.value,
        limit: Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : undefined,
        overlayText: aiArtOverlayText.value,
        watermark: aiArtWatermark.value,
      }),
    })
    const data = await res.json().catch(() => ({})) as { status?: AiArtJob; error?: string }
    if (!res.ok) {
      musicError.value = data.error || 'AI cover generation is already running.'
      return
    }
    if (data.status) aiArtJob.value = data.status
    musicNotice.value = 'Started Phase 5.5 two-pass AI cover generation (Ollama prompts → Diffusion + Pillow).'
    startMusicPolling()
  } catch (err) {
    musicError.value = err instanceof Error ? err.message : 'Failed to start AI cover generation'
  }
}

async function cancelAiArtGeneration() {
  musicError.value = ''
  const res = await fetch('/api/settings/music/artwork/ai/cancel', { method: 'POST' })
  if (res.ok) {
    const data = await res.json() as { status: AiArtJob }
    aiArtJob.value = data.status
    musicNotice.value = 'Stopping AI cover generation...'
  }
}

async function loadAiGallery() {
  loadingAiGallery.value = true
  try {
    const params = new URLSearchParams({ limit: '60' })
    if (aiGalleryQuery.value.trim()) params.set('q', aiGalleryQuery.value.trim())
    const res = await fetch(`/api/settings/music/artwork/ai?${params.toString()}`)
    if (res.ok) {
      const data = await res.json() as { total: number; items: AiArtGalleryItem[] }
      aiGalleryTotal.value = data.total
      aiGalleryItems.value = data.items
    }
  } finally {
    loadingAiGallery.value = false
  }
}

async function toggleAiGallery() {
  showAiGallery.value = !showAiGallery.value
  if (showAiGallery.value) {
    await loadAiGallery()
  }
}

function openAiArtPreview(item: AiArtGalleryItem) {
  selectedAiArtItem.value = item
  selectedAiPromptDraft.value = item.prompt || ''
}

function closeAiArtPreview() {
  selectedAiArtItem.value = null
  selectedAiPromptDraft.value = ''
}

async function regenerateSingleAiAlbum(item: AiArtGalleryItem, customPrompt?: string) {
  musicError.value = ''
  musicNotice.value = ''
  busyAiAlbumId.value = item.albumId
  try {
    const res = await fetch('/api/settings/music/artwork/ai/regenerate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        albumId: item.albumId,
        customPrompt: customPrompt?.trim() || undefined,
        llmModel: musicLlmModel.value.trim() || 'gemma4:12b',
        overlayText: aiArtOverlayText.value,
        watermark: aiArtWatermark.value,
      }),
    })
    const data = await res.json().catch(() => ({})) as { error?: string }
    if (!res.ok) {
      musicError.value = data.error || 'Failed to regenerate album cover'
      return
    }
    musicNotice.value = `Regenerated AI cover for ${item.artist} — ${item.album}.`
    await Promise.all([loadAiGallery(), fetchMusicSettings(false)])
    if (selectedAiArtItem.value?.albumId === item.albumId) {
      const updated = aiGalleryItems.value.find((i) => i.albumId === item.albumId) ?? null
      selectedAiArtItem.value = updated
      if (updated) selectedAiPromptDraft.value = updated.prompt || ''
    }
  } catch (err) {
    musicError.value = err instanceof Error ? err.message : 'Failed to regenerate album cover'
  } finally {
    busyAiAlbumId.value = null
  }
}

async function removeSingleAiAlbum(item: AiArtGalleryItem) {
  musicError.value = ''
  musicNotice.value = ''
  busyAiAlbumId.value = item.albumId
  try {
    const res = await fetch(`/api/settings/music/artwork/ai/${encodeURIComponent(item.albumId)}`, {
      method: 'DELETE',
    })
    if (res.ok) {
      musicNotice.value = `Removed AI cover for ${item.artist} — ${item.album}.`
      if (selectedAiArtItem.value?.albumId === item.albumId) closeAiArtPreview()
      await Promise.all([loadAiGallery(), fetchMusicSettings(false)])
    }
  } finally {
    busyAiAlbumId.value = null
  }
}

async function uploadReplacementCover(item: AiArtGalleryItem, event: Event) {
  const input = event.target as HTMLInputElement | null
  const file = input?.files?.[0]
  if (!file) return
  musicError.value = ''
  musicNotice.value = ''
  busyAiAlbumId.value = item.albumId
  try {
    const form = new FormData()
    form.append('file', file)
    const res = await fetch(`/api/settings/music/artwork/ai/${encodeURIComponent(item.albumId)}/upload`, {
      method: 'POST',
      body: form,
    })
    const data = await res.json().catch(() => ({})) as { error?: string }
    if (!res.ok) {
      musicError.value = data.error || 'Failed to upload replacement cover'
      return
    }
    musicNotice.value = `Replaced AI cover with uploaded image (locked) for ${item.artist} — ${item.album}.`
    if (selectedAiArtItem.value?.albumId === item.albumId) closeAiArtPreview()
    await Promise.all([loadAiGallery(), fetchMusicSettings(false)])
  } finally {
    busyAiAlbumId.value = null
    if (input) input.value = ''
  }
}

async function triggerMusicEnrich(mode: 'full' | 'tags_only') {
  musicError.value = ''
  musicNotice.value = ''
  try {
    const res = await fetch('/api/settings/music/enrich', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        mode,
        force: musicForceReenrich.value,
        llmModel: musicLlmModel.value.trim() || 'gemma4:12b',
        embeddingModel: musicEmbedModel.value.trim() || 'bge-m3',
      }),
    })
    const data = await res.json().catch(() => ({})) as { started?: boolean; status?: MusicEnrichJob; error?: string }
    if (!res.ok) {
      musicError.value = data.error || 'A music enrichment job is already running.'
      return
    }
    if (data.status) musicJob.value = data.status
    musicNotice.value = mode === 'full'
      ? `Started Radio DJ enrichment (${musicLlmModel.value} + ${musicEmbedModel.value}).`
      : 'Started tag, cover art, and ReplayGain scan.'
    startMusicPolling()
  } catch (err) {
    musicError.value = err instanceof Error ? err.message : 'Failed to start enrichment'
  }
}

async function cancelMusicEnrich() {
  musicError.value = ''
  const res = await fetch('/api/settings/music/enrich/cancel', { method: 'POST' })
  if (res.ok) {
    const data = await res.json() as { status: MusicEnrichJob }
    musicJob.value = data.status
    musicNotice.value = 'Cancelling enrichment after the current album finishes...'
  }
}

async function toggleMissingArtList() {
  showMissingArt.value = !showMissingArt.value
  if (!showMissingArt.value) return
  loadingMissingArt.value = true
  try {
    const res = await fetch('/api/settings/music/missing-art?limit=100')
    if (res.ok) {
      const data = await res.json() as { albums: MissingArtAlbum[] }
      missingArtAlbums.value = data.albums
    }
  } finally {
    loadingMissingArt.value = false
  }
}

onMounted(() => {
  initTheme()
  fetchIgnorePatterns()
  fetchSubsonicAccounts()
  fetchMusicSettings()
})

onBeforeUnmount(() => {
  stopMusicPolling()
})

interface MediaDirectory {
  id: string
  path: string
  label: string | null
  defaultCategoryId: string | null
  defaultCategory: CategorySummary | null
  enabled: boolean
  lastScannedAt: string | null
  totalFiles?: number
  uncategorizedCount?: number
  breakdown?: Record<string, number>
}

interface ScanSchedule {
  intervalSeconds: number | null
  nextRunAt: string | null
  lastRunAt: string | null
  lastError: string | null
}

const storagePaths = ref<{ hostPath: string | null; containerPath: string | null }>({ hostPath: null, containerPath: null })
const schedule = ref<ScanSchedule | null>(null)
const intervalHours = ref('1')
const storageError = ref('')
const storageNotice = ref('')
const savingSchedule = ref(false)
const newDefaultCategoryId = ref('')
const savingDirCategory = ref<Record<string, boolean>>({})

async function fetchStorageSettings(updateInterval = true) {
  try {
    const res = await fetch('/api/settings/storage')
    if (!res.ok) throw new Error('Unable to load storage settings')
    const data = await res.json() as { hostPath: string | null; containerPath: string | null; schedule: ScanSchedule }
    storagePaths.value = { hostPath: data.hostPath, containerPath: data.containerPath }
    const previousRun = schedule.value?.lastRunAt
    schedule.value = data.schedule
    if (updateInterval && data.schedule.intervalSeconds !== null) intervalHours.value = String(data.schedule.intervalSeconds / 3600)
    if (!updateInterval && data.schedule.lastRunAt !== previousRun) await fetchDirectories()
  } catch (error) {
    storageError.value = error instanceof Error ? error.message : 'Unable to load storage settings'
  }
}

async function saveSchedule(enabled: boolean) {
  const seconds = enabled ? Number(intervalHours.value) * 3600 : null
  if (seconds !== null && (!Number.isFinite(seconds) || Math.round(seconds) < 60 || Math.round(seconds) > 31536000)) {
    storageError.value = 'Enter an interval between one minute and 365 days.'
    return
  }
  storageError.value = ''
  savingSchedule.value = true
  try {
    const res = await fetch('/api/settings/scan-schedule', {
      method: 'PUT', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ intervalSeconds: seconds === null ? null : Math.round(seconds) }),
    })
    if (!res.ok) throw new Error('Unable to save rescan schedule')
    schedule.value = await res.json()
  } catch (error) {
    storageError.value = error instanceof Error ? error.message : 'Unable to save rescan schedule'
  } finally {
    savingSchedule.value = false
  }
}

async function updateDirectoryCategory(dirId: string, defaultCategoryId: string, applyToUncategorized = false) {
  storageError.value = ''
  storageNotice.value = ''
  savingDirCategory.value[dirId] = true
  try {
    const res = await fetch(`/api/directories/${encodeURIComponent(dirId)}/category`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        defaultCategoryId: defaultCategoryId || null,
        applyToUncategorized,
      }),
    })
    if (!res.ok) throw new Error('Unable to save default category')
    const data = await res.json() as { appliedCount?: number }
    if (applyToUncategorized) {
      storageNotice.value = `Applied default category to ${data.appliedCount ?? 0} uncategorized file(s).`
    }
    await Promise.all([fetchDirectories(), fetchCategories(true)])
  } catch (error) {
    storageError.value = error instanceof Error ? error.message : 'Unable to save default category'
  } finally {
    savingDirCategory.value[dirId] = false
  }
}

// Category labels for badges
const categoryLabels: Record<string, string> = {
  image: 'Photos',
  video: 'Videos',
  audio: 'Music',
  pdf: 'PDFs',
  epub: 'eBooks',
  document: 'Docs',
  other: 'Other'
}

const directories = ref<MediaDirectory[]>([])
const newPath = ref('')
const newLabel = ref('')
const isLoading = ref(false)
const isScanning = ref<Record<string, boolean>>({})
const isScanningAll = ref(false)

async function fetchDirectories() {
  try {
    const res = await fetch('/api/directories')
    if (!res.ok) throw new Error('Unable to load monitored folders')
    directories.value = await res.json()
  } catch (err) {
    console.error('Failed to load directories', err)
    storageError.value = 'Unable to load monitored folders.'
  }
}

async function addDirectory() {
  if (!newPath.value.trim()) return
  isLoading.value = true
  storageError.value = ''

  try {
    const res = await fetch('/api/directories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        path: newPath.value,
        label: newLabel.value,
        defaultCategoryId: newDefaultCategoryId.value || null,
      })
    })

    if (res.ok) {
      newPath.value = ''
      newLabel.value = ''
      newDefaultCategoryId.value = ''
      await fetchDirectories()
    } else throw new Error('Unable to add monitored folder')
  } catch (error) {
    storageError.value = error instanceof Error ? error.message : 'Unable to add monitored folder'
  } finally {
    isLoading.value = false
  }
}

async function removeDirectory(id: string) {
  storageError.value = ''
  try {
    const res = await fetch('/api/directories/' + encodeURIComponent(id), { method: 'DELETE' })
    if (!res.ok) throw new Error('Unable to remove monitored folder')
    await fetchDirectories()
  } catch (error) {
    storageError.value = error instanceof Error ? error.message : 'Unable to remove monitored folder'
  }
}

// Scan all user directories
async function triggerScanAll() {
  if (isScanningAll.value) return
  isScanningAll.value = true

  try {
    const res = await fetch('/api/scan', { method: 'POST' })
    if (!res.ok) throw new Error(`Scan failed (${res.status})`)
    const data = await res.json()
    console.log(`Scan completed: ${data.totalIndexed} indexed, ${data.totalSkipped} skipped, ${data.totalPruned} stale entries removed.`)
    await Promise.all([fetchDirectories(), fetchCategories(true)])
  } catch (err) {
    console.error('Scan failed', err)
    storageError.value = err instanceof Error ? err.message : 'Scan failed'
  } finally {
    isScanningAll.value = false
  }
}

// Scan a specific directory
async function triggerSingleScan(id: string) {
  if (isScanning.value[id]) return
  isScanning.value[id] = true

  try {
    const res = await fetch(`/api/scan/${id}`, { method: 'POST' })
    if (!res.ok) throw new Error(`Scan failed (${res.status})`)
    await Promise.all([fetchDirectories(), fetchCategories(true)])
  } catch (err) {
    console.error('Directory scan failed', err)
    storageError.value = err instanceof Error ? err.message : 'Directory scan failed'
  } finally {
    isScanning.value[id] = false
  }
}

function formatDate(isoStr: string | null) {
  if (!isoStr) return 'Never scanned'
  return new Date(isoStr).toLocaleString()
}

let storageTimer: ReturnType<typeof setInterval>
onMounted(() => {
  fetchDirectories()
  fetchStorageSettings()
  void fetchCategories()
  storageTimer = setInterval(() => {
    if (activeCategory.value === 'storage' && !savingSchedule.value) void fetchStorageSettings(false)
  }, 15000)
})
onBeforeUnmount(() => clearInterval(storageTimer))
</script>

<template>
  <div class="min-h-screen bg-gemini-bg text-gemini-text flex flex-col transition-colors duration-200">
    <!-- Settings Main Container -->
    <main class="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8">
      <!-- Header -->
      <div class="mb-8">
        <h1 class="text-3xl font-semibold tracking-tight text-gemini-text">
          Settings
        </h1>
        <p class="text-base text-gemini-subtext mt-1">
          Manage your app preferences, media indexing configurations, and interface options.
        </p>
      </div>

      <!-- Two-Column Grid Layout -->
      <div class="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">

        <!-- Left Column: Categories Navigation -->
        <aside class="lg:col-span-4 xl:col-span-3">
          <nav class="bg-gemini-card border border-gemini-border rounded-3xl p-3 shadow-sm space-y-1">
            <button v-for="cat in categories" :key="cat.id" @click="activeCategory = cat.id"
              class="w-full flex items-center gap-3.5 px-4 py-3 rounded-xl text-sm font-medium transition-all text-left cursor-pointer"
              :class="[
                activeCategory === cat.id
                  ? 'bg-gemini-surface text-gemini-blue font-semibold shadow-xs'
                  : 'text-gemini-subtext hover:bg-gemini-surface/60 hover:text-gemini-text'
              ]">
              <component :is="cat.icon" class="h-5 w-5 shrink-0"
                :class="activeCategory === cat.id ? 'text-gemini-blue' : 'text-gemini-subtext'" />
              <span class="truncate">{{ cat.label }}</span>
            </button>
          </nav>
        </aside>

        <!-- Right Column: Settings Panel -->
        <section class="lg:col-span-8 xl:col-span-9">
          <div
            class="bg-gemini-card border border-gemini-border rounded-3xl p-6 sm:p-8 shadow-sm transition-colors duration-200">

            <!-- Category: Theme & Appearance -->
            <div v-if="activeCategory === 'theme'" class="space-y-6">
              <div>
                <h2 class="text-xl font-semibold text-gemini-text">Theme & Appearance</h2>
                <p class="text-sm text-gemini-subtext mt-1">
                  Choose how WolfDrive appears on your screen. Select a light or dark theme, or sync with your system
                  display preference.
                </p>
              </div>

              <hr class="border-gemini-border" />

              <!-- Theme Cards Selection Grid -->
              <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <!-- Light Theme Option -->
                <button @click="applyTheme('light')"
                  class="group relative flex flex-col items-center justify-between p-5 rounded-2xl border text-center transition-all cursor-pointer"
                  :class="[
                    selectedTheme === 'light'
                      ? 'border-gemini-blue bg-gemini-surface ring-2 ring-gemini-blue/20'
                      : 'border-gemini-border bg-gemini-card hover:border-gemini-subtext/40 hover:bg-gemini-surface/40'
                  ]">
                  <div
                    class="flex items-center justify-center h-12 w-12 rounded-full bg-amber-100 text-amber-600 dark:bg-amber-950/60 dark:text-amber-400 mb-4 transition-transform group-hover:scale-105">
                    <Sun class="h-6 w-6" />
                  </div>
                  <div class="space-y-1">
                    <span class="block text-base font-medium text-gemini-text">Light Mode</span>
                    <span class="block text-xs text-gemini-subtext">Bright and high-contrast interface</span>
                  </div>
                  <div v-if="selectedTheme === 'light'"
                    class="absolute top-3 right-3 h-5 w-5 rounded-full bg-gemini-blue text-white flex items-center justify-center">
                    <Check class="h-3.5 w-3.5 stroke-3" />
                  </div>
                </button>

                <!-- Dark Theme Option -->
                <button @click="applyTheme('dark')"
                  class="group relative flex flex-col items-center justify-between p-5 rounded-2xl border text-center transition-all cursor-pointer"
                  :class="[
                    selectedTheme === 'dark'
                      ? 'border-gemini-blue bg-gemini-surface ring-2 ring-gemini-blue/20'
                      : 'border-gemini-border bg-gemini-card hover:border-gemini-subtext/40 hover:bg-gemini-surface/40'
                  ]">
                  <div
                    class="flex items-center justify-center h-12 w-12 rounded-full bg-indigo-100 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-400 mb-4 transition-transform group-hover:scale-105">
                    <Moon class="h-6 w-6" />
                  </div>
                  <div class="space-y-1">
                    <span class="block text-base font-medium text-gemini-text">Dark Mode</span>
                    <span class="block text-xs text-gemini-subtext">Reduced glare for low light</span>
                  </div>
                  <div v-if="selectedTheme === 'dark'"
                    class="absolute top-3 right-3 h-5 w-5 rounded-full bg-gemini-blue text-white flex items-center justify-center">
                    <Check class="h-3.5 w-3.5 stroke-3" />
                  </div>
                </button>

                <!-- System Theme Option -->
                <button @click="applyTheme('system')"
                  class="group relative flex flex-col items-center justify-between p-5 rounded-2xl border text-center transition-all cursor-pointer"
                  :class="[
                    selectedTheme === 'system'
                      ? 'border-gemini-blue bg-gemini-surface ring-2 ring-gemini-blue/20'
                      : 'border-gemini-border bg-gemini-card hover:border-gemini-subtext/40 hover:bg-gemini-surface/40'
                  ]">
                  <div
                    class="flex items-center justify-center h-12 w-12 rounded-full bg-slate-200 dark:bg-slate-800 text-slate-700 dark:text-slate-200 mb-4 transition-transform group-hover:scale-105">
                    <Monitor class="h-6 w-6" />
                  </div>
                  <div class="space-y-1">
                    <span class="block text-base font-medium text-gemini-text">System Default</span>
                    <span class="block text-xs text-gemini-subtext">Sync with OS theme settings</span>
                  </div>
                  <div v-if="selectedTheme === 'system'"
                    class="absolute top-3 right-3 h-5 w-5 rounded-full bg-gemini-blue text-white flex items-center justify-center">
                    <Check class="h-3.5 w-3.5 stroke-3" />
                  </div>
                </button>
              </div>
            </div>

            <!-- Placeholder Panels for Future Settings -->

            <!-- Beginning of storage section -->
            <!-- Category: Storage & Indexing -->
            <div v-if="activeCategory === 'storage'" class="space-y-6">
              <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div>
                  <h2 class="text-xl font-semibold text-gemini-text">Storage & Media Directories</h2>
                  <p class="text-sm text-gemini-subtext mt-1">
                    Configure host file system directories to index photos, videos, audio, and documents.
                  </p>
                </div>

                <!-- Global Rescan All Button -->
                <button @click="triggerScanAll" :disabled="isScanningAll || directories.length === 0"
                  class="bg-gemini-surface border border-gemini-border text-gemini-text rounded-xl px-4 py-2 text-sm font-medium hover:bg-gemini-card transition-colors flex items-center justify-center gap-2 cursor-pointer shrink-0 disabled:opacity-50">
                  <RefreshCw class="h-4 w-4 text-gemini-blue" :class="{ 'animate-spin': isScanningAll }" />
                  <span>{{ isScanningAll ? 'Scanning All...' : 'Rescan All Folders Now' }}</span>
                </button>
              </div>

              <hr class="border-gemini-border" />

              <p v-if="storageError" role="alert" class="text-sm text-red-500">{{ storageError }}</p>
              <p v-if="storageNotice" class="text-sm text-gemini-blue">{{ storageNotice }}</p>
              <div class="bg-gemini-surface p-4 rounded-xl space-y-1 text-sm">
                <p>Host storage path (informational): <span class="font-mono">{{ storagePaths.hostPath || 'Not configured' }}</span></p>
                <p>Container storage path: <span class="font-mono">{{ storagePaths.containerPath || 'Not configured' }}</span></p>
                <p class="text-gemini-subtext">Enter paths visible to the WolfDrive server, such as the container path above.</p>
              </div>

              <div class="bg-gemini-surface p-4 rounded-xl space-y-3">
                <h3 class="text-sm font-semibold">Automatic rescans</h3>
                <p class="text-sm text-gemini-subtext">A global elapsed interval for rescans and future AI processing. AI generation is not yet available.</p>
                <div class="flex flex-wrap items-center gap-2">
                  <label for="scan-hours" class="text-sm">Interval in hours</label>
                  <BaseInput id="scan-hours" v-model="intervalHours" type="number" min="0" step="any" class="max-w-32" />
                  <BaseButton variant="primary" :disabled="savingSchedule || !schedule" @click="saveSchedule(true)">Save and enable</BaseButton>
                  <BaseButton :disabled="savingSchedule || !schedule || schedule.intervalSeconds === null" @click="saveSchedule(false)">Disable</BaseButton>
                </div>
                <p class="text-sm text-gemini-subtext">
                  {{ schedule?.nextRunAt ? `Next scan: ${formatDate(schedule.nextRunAt)}` : 'Automatic rescans are disabled.' }}
                </p>
                <p v-if="schedule?.lastRunAt" class="text-sm text-gemini-subtext">Last scheduled attempt: {{ formatDate(schedule.lastRunAt) }}</p>
                <p v-if="schedule?.lastError" role="alert" class="text-sm text-gemini-text">Last scheduled scan failed: {{ schedule.lastError }}</p>
              </div>

              <!-- Add Directory Form -->
              <form @submit.prevent="addDirectory"
                class="bg-gemini-surface p-4 rounded-2xl border border-gemini-border space-y-4">
                <h3 class="text-sm font-semibold text-gemini-text flex items-center gap-2">
                  <FolderPlus class="h-4 w-4 text-gemini-blue" />
                  Add Media Directory
                </h3>

                <div class="grid grid-cols-1 sm:grid-cols-12 gap-3">
                  <input v-model="newPath" type="text" placeholder="/mnt/storage/media or /home/user/Pictures"
                    class="sm:col-span-5 bg-gemini-card border border-gemini-border rounded-xl px-3.5 py-2 text-sm text-gemini-text focus:outline-none focus:border-gemini-blue"
                    required />
                  <input v-model="newLabel" type="text" placeholder="Label (optional)"
                    class="sm:col-span-3 bg-gemini-card border border-gemini-border rounded-xl px-3.5 py-2 text-sm text-gemini-text focus:outline-none focus:border-gemini-blue" />
                  <select v-model="newDefaultCategoryId" aria-label="Default category"
                    class="sm:col-span-2 bg-gemini-card border border-gemini-border rounded-xl px-3 py-2 text-sm text-gemini-text focus:outline-none focus:border-gemini-blue">
                    <option value="">No default</option>
                    <option v-for="cat in allCategories" :key="cat.id" :value="cat.id">{{ cat.name }}</option>
                  </select>
                  <button type="submit" :disabled="isLoading"
                    class="sm:col-span-2 bg-gemini-blue text-white rounded-xl px-4 py-2 text-sm font-medium hover:opacity-90 transition-opacity flex items-center justify-center gap-2 cursor-pointer disabled:opacity-50">
                    Add Path
                  </button>
                </div>
              </form>

              <!-- Add inside Storage category panel in SettingsView.vue -->
              <div class="bg-gemini-surface p-5 rounded-2xl border border-gemini-border space-y-4 mt-6">
                <div class="flex items-center justify-between">
                  <div>
                    <h3 class="text-sm font-semibold text-gemini-text flex items-center gap-2">
                      <FileCode class="h-4 w-4 text-gemini-blue" />
                      Global Ignore List
                    </h3>
                    <p class="text-xs text-gemini-subtext mt-0.5">
                      Enter file names, glob patterns, or folder names (one per line). Negated rules are not supported.
                    </p>
                  </div>

                  <BaseButton variant="primary" @click="saveIgnorePatterns">
                    <Save class="h-3.5 w-3.5" />
                    <span>Save Rules</span>
                  </BaseButton>
                </div>
                <IgnoreReviewModal v-if="reviewPatterns" :patterns="reviewPatterns"
                  @close="reviewPatterns = null" @saved="ignoreRulesSaved" />

                <textarea v-model="ignoreText" rows="6"
                  placeholder="node_modules/&#10;.git/&#10;*.tmp&#10;*.log&#10;.DS_Store"
                  class="w-full bg-gemini-card border border-gemini-border rounded-xl p-3 text-xs font-mono text-gemini-text focus:outline-none focus:border-gemini-blue transition-colors leading-relaxed"></textarea>
              </div>

              <!-- Indexed Directories List -->
              <div class="space-y-3">
                <h3 class="text-sm font-semibold text-gemini-text">Monitored Folders</h3>

                <div v-if="directories.length === 0"
                  class="text-sm text-gemini-subtext p-6 text-center border border-dashed border-gemini-border rounded-2xl">
                  No media directories added yet. Add a filesystem path above to get started.
                </div>

                <!-- Monitored Folders Row Item -->
                <div v-for="dir in directories" :key="dir.id"
                  class="p-4 bg-gemini-card border border-gemini-border rounded-2xl space-y-3">
                  <!-- Top Row: Icon, Path & Actions -->
                  <div class="flex items-center justify-between">
                    <div class="flex items-center gap-3.5 min-w-0">
                      <div class="h-10 w-10 rounded-xl bg-gemini-surface flex items-center justify-center shrink-0">
                        <Folder class="h-5 w-5 text-gemini-blue" />
                      </div>
                      <div class="min-w-0">
                        <div class="flex items-center gap-2">
                          <span class="block text-sm font-semibold text-gemini-text truncate">
                            {{ dir.label || dir.path }}
                          </span>
                          <span v-if="dir.totalFiles !== undefined"
                            class="inline-flex items-center gap-1.5 text-xs font-mono font-medium px-2.5 py-0.5 rounded-md bg-gemini-surface border border-gemini-border/60">
                            <span class="text-gemini-text font-semibold">Files:</span>
                            <span class="text-gemini-subtext font-bold">{{ dir.totalFiles.toLocaleString() }}</span>
                          </span>
                        </div>
                        <span class="block text-xs font-mono text-gemini-subtext truncate mt-0.5">
                          {{ dir.path }} &bull; Last scanned: {{ formatDate(dir.lastScannedAt) }}
                        </span>
                      </div>
                    </div>

                    <div class="flex items-center gap-2">
                      <button @click="triggerSingleScan(dir.id)" :disabled="isScanning[dir.id]"
                        class="p-2 text-gemini-subtext hover:text-gemini-blue hover:bg-gemini-surface rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                        title="Rescan directory">
                        <RefreshCw class="h-4 w-4" :class="{ 'animate-spin': isScanning[dir.id] }" />
                      </button>

                      <button @click="removeDirectory(dir.id)"
                        class="p-2 text-gemini-subtext hover:text-red-500 hover:bg-gemini-surface rounded-lg transition-colors cursor-pointer"
                        title="Remove directory">
                        <Trash2 class="h-4 w-4" />
                      </button>
                    </div>
                  </div>

                  <div class="flex flex-wrap items-center justify-between gap-3 border-t border-gemini-border pt-3">
                    <div class="flex flex-wrap items-center gap-2">
                      <label :for="`dir-cat-${dir.id}`" class="text-sm text-gemini-subtext">Default category:</label>
                      <select :id="`dir-cat-${dir.id}`" :value="dir.defaultCategoryId ?? ''"
                        :disabled="savingDirCategory[dir.id]"
                        class="rounded-xl border border-gemini-border bg-gemini-surface px-3 py-1.5 text-sm text-gemini-text focus:border-gemini-blue focus:outline-none"
                        @change="updateDirectoryCategory(dir.id, ($event.target as HTMLSelectElement).value, false)">
                        <option value="">None (use file-type rules)</option>
                        <option v-for="cat in allCategories" :key="cat.id" :value="cat.id">{{ cat.name }}</option>
                      </select>
                      <span v-if="dir.uncategorizedCount" class="font-mono text-xs text-gemini-subtext">
                        {{ dir.uncategorizedCount.toLocaleString() }} uncategorized
                      </span>
                    </div>
                    <BaseButton v-if="dir.defaultCategoryId && dir.uncategorizedCount"
                      :disabled="savingDirCategory[dir.id]"
                      @click="updateDirectoryCategory(dir.id, dir.defaultCategoryId, true)">
                      Apply to uncategorized
                    </BaseButton>
                  </div>

                  <!-- Bottom Row: Category Badges Breakdown -->
                  <div v-if="dir.breakdown && Object.keys(dir.breakdown).length > 0"
                    class="flex items-center gap-2 pt-2 border-t border-gemini-border/50 flex-wrap">
                    <span v-for="(count, catKey) in dir.breakdown" :key="catKey"
                      class="text-xs px-2.5 py-1 rounded-lg bg-gemini-surface border border-gemini-border/60 text-gemini-subtext flex items-center gap-1.5">
                      <span class="font-medium text-gemini-text">{{ categoryLabels[catKey] || catKey }}:</span>
                      <span class="font-mono text-gemini-subtext font-semibold">{{ count.toLocaleString() }}</span>
                    </span>
                  </div>
                </div>
              </div>
            </div>
            <!-- end of storage section -->

            <div v-else-if="activeCategory === 'music'" class="space-y-6">
              <div>
                <h2 class="text-xl font-semibold text-gemini-text">Music &amp; Radio DJ</h2>
                <p class="text-sm text-gemini-subtext">
                  Enrich your audio library with local Ollama models for semantic Radio DJ recommendations, track ReplayGain levels, and audit missing album cover art.
                </p>
              </div>

              <p v-if="musicError" role="alert"
                class="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-sm text-red-500">
                {{ musicError }}
              </p>
              <p v-if="musicNotice"
                class="rounded-xl border border-gemini-blue/30 bg-gemini-blue/10 px-4 py-2.5 text-sm text-gemini-blue">
                {{ musicNotice }}
              </p>

              <!-- Coverage Stats -->
              <div v-if="musicStats" class="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                <div class="rounded-2xl border border-gemini-border bg-gemini-surface/50 p-4 space-y-1">
                  <div class="text-xs font-medium text-gemini-subtext">Radio DJ Embeddings</div>
                  <div class="text-xl font-semibold text-gemini-text">
                    {{ musicStats.embeddedTracks.toLocaleString() }}
                    <span class="text-xs font-normal text-gemini-subtext">/ {{ musicStats.totalAudioTracks.toLocaleString() }}</span>
                  </div>
                </div>
                <div class="rounded-2xl border border-gemini-border bg-gemini-surface/50 p-4 space-y-1">
                  <div class="text-xs font-medium text-gemini-subtext">Acoustic Features (Phase 3)</div>
                  <div class="text-xl font-semibold text-gemini-text">
                    {{ musicStats.tracksWithAcoustics.toLocaleString() }}
                    <span class="text-xs font-normal text-gemini-subtext">/ {{ musicStats.totalAudioTracks.toLocaleString() }}</span>
                  </div>
                  <div class="text-xs text-gemini-subtext">BPM, energy, brightness, danceability</div>
                </div>
                <div class="rounded-2xl border border-gemini-border bg-gemini-surface/50 p-4 space-y-1">
                  <div class="text-xs font-medium text-gemini-subtext">MusicBrainz Artist Graph (Phase 4)</div>
                  <div class="text-xl font-semibold text-gemini-text">
                    {{ musicStats.syncedArtists.toLocaleString() }}
                    <span class="text-xs font-normal text-gemini-subtext">/ {{ musicStats.uniqueMbArtists.toLocaleString() }} artists</span>
                  </div>
                  <div class="text-xs text-gemini-subtext">
                    {{ musicStats.artistRelationCount.toLocaleString() }} edges ({{ musicStats.libraryConnectedRelations.toLocaleString() }} in library)
                  </div>
                </div>
                <div class="rounded-2xl border border-gemini-border bg-gemini-surface/50 p-4 space-y-1">
                  <div class="text-xs font-medium text-gemini-subtext">Cover Art Coverage</div>
                  <div class="text-xl font-semibold text-gemini-text">
                    {{ musicStats.tracksWithArt.toLocaleString() }}
                    <span class="text-xs font-normal text-gemini-subtext">/ {{ musicStats.totalAudioTracks.toLocaleString() }}</span>
                  </div>
                  <div class="text-xs text-gemini-subtext">
                    {{ (musicStats.tracksWithEmbeddedArt ?? 0).toLocaleString() }} embedded<template v-if="musicStats.tracksWithFolderArt"> &middot; {{ musicStats.tracksWithFolderArt.toLocaleString() }} folder</template> &middot; {{ (musicStats.tracksWithOnlineArt ?? 0).toLocaleString() }} online &middot; {{ (musicStats.tracksWithAiArt ?? 0).toLocaleString() }} AI<template v-if="musicStats.tracksMissingArt > 0"> &middot; {{ musicStats.tracksMissingArt.toLocaleString() }} missing</template>
                  </div>
                </div>
                <div class="rounded-2xl border border-gemini-border bg-gemini-surface/50 p-4 space-y-1">
                  <div class="text-xs font-medium text-gemini-subtext">ReplayGain Tags</div>
                  <div class="text-xl font-semibold text-gemini-text">
                    {{ musicStats.tracksWithReplayGain.toLocaleString() }}
                    <span class="text-xs font-normal text-gemini-subtext">/ {{ musicStats.totalAudioTracks.toLocaleString() }}</span>
                  </div>
                </div>
                <div class="rounded-2xl border border-gemini-border bg-gemini-surface/50 p-4 space-y-1">
                  <div class="text-xs font-medium text-gemini-subtext">Genres &amp; MusicBrainz IDs</div>
                  <div class="text-xl font-semibold text-gemini-text">
                    {{ musicStats.tracksWithGenres.toLocaleString() }}
                    <span class="text-xs font-normal text-gemini-subtext">genres</span>
                  </div>
                  <div class="text-xs text-gemini-subtext">
                    {{ musicStats.tracksWithMbid.toLocaleString() }} tracks with MBID
                  </div>
                </div>
                <div class="rounded-2xl border border-gemini-border bg-gemini-surface/50 p-4 space-y-1">
                  <div class="text-xs font-medium text-gemini-subtext">Vocals / Instrumental (Phase 7.1)</div>
                  <div class="text-xl font-semibold text-gemini-text">
                    {{ (musicStats.tracksWithVocalAnalysis ?? 0).toLocaleString() }}
                    <span class="text-xs font-normal text-gemini-subtext">/ {{ musicStats.totalAudioTracks.toLocaleString() }}</span>
                  </div>
                  <div class="text-xs text-gemini-subtext">
                    {{ (musicStats.vocalTracks ?? 0).toLocaleString() }} vocals &middot; {{ (musicStats.instrumentalTracks ?? 0).toLocaleString() }} instrumental
                  </div>
                </div>
                <div class="rounded-2xl border border-gemini-border bg-gemini-surface/50 p-4 space-y-1">
                  <div class="text-xs font-medium text-gemini-subtext">Song Lyrics (LRCLIB)</div>
                  <div class="text-xl font-semibold text-gemini-text">
                    {{ (musicStats.tracksWithLyrics ?? 0).toLocaleString() }}
                    <span class="text-xs font-normal text-gemini-subtext">/ {{ musicStats.totalAudioTracks.toLocaleString() }}</span>
                  </div>
                  <div class="text-xs text-gemini-subtext">
                    {{ (musicStats.syncedLyricsTracks ?? 0).toLocaleString() }} synced &middot; {{ (musicStats.plainLyricsTracks ?? 0).toLocaleString() }} plain &middot; {{ (musicStats.lyricsCheckedTracks ?? 0).toLocaleString() }} checked
                  </div>
                </div>
              </div>

              <!-- AI Enrichment Runner -->
              <section class="rounded-3xl border border-gemini-border bg-gemini-surface/40 p-6 space-y-5">
                <div class="space-y-1">
                  <h3 class="text-base font-semibold tracking-tight text-gemini-text">
                    Local AI Profiling &amp; Embeddings
                  </h3>
                  <p class="text-sm text-gemini-subtext">
                    Batches tracks by album through Ollama to generate genre/mood profiles and dense vector embeddings stored in SQLite. Resumable — already-embedded tracks are skipped unless forced.
                  </p>
                </div>

                <div class="grid gap-4 sm:grid-cols-2">
                  <label class="block space-y-1.5 text-sm font-medium text-gemini-text">
                    <span>Profiling LLM (Ollama)</span>
                    <BaseInput v-model="musicLlmModel" :disabled="musicJob?.running" placeholder="gemma4:12b" />
                  </label>
                  <label class="block space-y-1.5 text-sm font-medium text-gemini-text">
                    <span>Embedding Model (Ollama)</span>
                    <BaseInput v-model="musicEmbedModel" :disabled="musicJob?.running" placeholder="bge-m3" />
                  </label>
                </div>

                <label class="inline-flex cursor-pointer items-center gap-2 text-xs text-gemini-text">
                  <input v-model="musicForceReenrich" type="checkbox" :disabled="musicJob?.running"
                    class="h-4 w-4 accent-gemini-blue" />
                  <span>Force re-scan &amp; re-embed all tracks (even if already enriched)</span>
                </label>

                <div class="flex flex-wrap items-center gap-3">
                  <BaseButton variant="primary" :disabled="musicJob?.running" @click="triggerMusicEnrich('full')">
                    <Sparkles class="h-4 w-4" />
                    <span>Run AI Enrichment</span>
                  </BaseButton>
                  <BaseButton variant="secondary" :disabled="musicJob?.running" @click="triggerMusicEnrich('tags_only')">
                    <RefreshCw class="h-4 w-4" />
                    <span>Scan Tags, Art &amp; Gain Only</span>
                  </BaseButton>
                  <BaseButton v-if="musicJob?.running" variant="secondary" @click="cancelMusicEnrich">
                    <Square class="h-4 w-4 text-red-500" />
                    <span>Stop</span>
                  </BaseButton>
                </div>

                <!-- Live Job Status -->
                <div v-if="musicJob && musicJob.phase !== 'idle'"
                  class="rounded-2xl border border-gemini-border bg-gemini-card p-4 space-y-2 text-xs">
                  <div class="flex items-center justify-between gap-2">
                    <span class="font-semibold text-gemini-text capitalize">
                      Status: {{ musicJob.phase.replace('_', ' ') }}
                    </span>
                    <span class="font-mono text-gemini-subtext">
                      {{ musicJob.processedTracks.toLocaleString() }} / {{ musicJob.totalTracks.toLocaleString() }} tracks
                      <template v-if="musicJob.totalAlbums > 0">
                        &middot; {{ musicJob.processedAlbums }} / {{ musicJob.totalAlbums }} albums
                      </template>
                    </span>
                  </div>
                  <div class="h-2 w-full overflow-hidden rounded-full bg-gemini-surface">
                    <div class="h-full rounded-full bg-gemini-blue transition-all duration-300"
                      :style="{ width: `${musicJob.totalTracks > 0 ? Math.min(100, Math.round((musicJob.processedTracks / musicJob.totalTracks) * 100)) : 0}%` }">
                    </div>
                  </div>
                  <p v-if="musicJob.currentAlbum" class="truncate text-gemini-subtext">
                    Processing: <span class="text-gemini-text">{{ musicJob.currentAlbum }}</span>
                  </p>
                  <p v-if="musicJob.lastError" class="text-red-500">
                    Error: {{ musicJob.lastError }}
                  </p>
                </div>
              </section>

              <!-- Phase 3: Acoustic Feature Analysis -->
              <section class="rounded-3xl border border-gemini-border bg-gemini-surface/40 p-6 space-y-4">
                <div class="space-y-1">
                  <h3 class="text-base font-semibold tracking-tight text-gemini-text">
                    Acoustic Feature Analysis (Phase 3)
                  </h3>
                  <p class="text-sm text-gemini-subtext">
                    Uses <code>ffmpeg</code> + local DSP to measure <strong>BPM</strong>, <strong>RMS Energy</strong>, <strong>Spectral Brightness</strong>, and <strong>Danceability</strong> across CPU cores so slow acoustic tracks don't bleed into high-energy queues.
                  </p>
                </div>

                <label class="inline-flex cursor-pointer items-center gap-2 text-xs text-gemini-text">
                  <input v-model="acousticForce" type="checkbox" :disabled="acousticJob?.running"
                    class="h-4 w-4 accent-gemini-blue" />
                  <span>Force re-analyze all tracks (even if already measured)</span>
                </label>

                <div class="flex flex-wrap items-center gap-3">
                  <BaseButton variant="primary" :disabled="acousticJob?.running" @click="triggerAcousticAnalysis">
                    <Activity class="h-4 w-4" />
                    <span>Run Acoustic Analysis</span>
                  </BaseButton>
                  <BaseButton v-if="acousticJob?.running" variant="secondary" @click="cancelAcousticAnalysis">
                    <Square class="h-4 w-4 text-red-500" />
                    <span>Stop</span>
                  </BaseButton>
                </div>

                <div v-if="acousticJob && acousticJob.phase !== 'idle'"
                  class="rounded-2xl border border-gemini-border bg-gemini-card p-4 space-y-2 text-xs">
                  <div class="flex items-center justify-between gap-2">
                    <span class="font-semibold text-gemini-text capitalize">
                      Status: {{ acousticJob.phase }}
                    </span>
                    <span class="font-mono text-gemini-subtext">
                      {{ acousticJob.processedTracks.toLocaleString() }} / {{ acousticJob.totalTracks.toLocaleString() }} tracks
                      <template v-if="acousticJob.failedTracks > 0">
                        &middot; {{ acousticJob.failedTracks }} failed
                      </template>
                    </span>
                  </div>
                  <div class="h-2 w-full overflow-hidden rounded-full bg-gemini-surface">
                    <div class="h-full rounded-full bg-gemini-blue transition-all duration-300"
                      :style="{ width: `${acousticJob.totalTracks > 0 ? Math.min(100, Math.round((acousticJob.processedTracks / acousticJob.totalTracks) * 100)) : 0}%` }">
                    </div>
                  </div>
                  <p v-if="acousticJob.currentTrack" class="truncate text-gemini-subtext">
                    Analyzing: <span class="text-gemini-text">{{ acousticJob.currentTrack }}</span>
                  </p>
                  <p v-if="acousticJob.lastError" class="text-red-500">
                    Last error: {{ acousticJob.lastError }}
                  </p>
                </div>
              </section>

              <!-- Phase 4: MusicBrainz Artist Relationship Graph -->
              <section class="rounded-3xl border border-gemini-border bg-gemini-surface/40 p-6 space-y-4">
                <div class="space-y-1">
                  <h3 class="text-base font-semibold tracking-tight text-gemini-text">
                    MusicBrainz Artist Relationship Graph (Phase 4)
                  </h3>
                  <p class="text-sm text-gemini-subtext">
                    Queries MusicBrainz (3s polite delay between requests) for each unique artist MBID in your library to map band members, collaborations, side projects, and producers for Radio DJ recommendations.
                  </p>
                </div>

                <label class="inline-flex cursor-pointer items-center gap-2 text-xs text-gemini-text">
                  <input v-model="mbForce" type="checkbox" :disabled="mbJob?.running"
                    class="h-4 w-4 accent-gemini-blue" />
                  <span>Force re-sync all artists (even if already cached)</span>
                </label>

                <div class="flex flex-wrap items-center gap-3">
                  <BaseButton variant="primary" :disabled="mbJob?.running" @click="triggerMusicBrainzSync">
                    <Network class="h-4 w-4" />
                    <span>Sync Artist Relations</span>
                  </BaseButton>
                  <BaseButton v-if="mbJob?.running" variant="secondary" @click="cancelMusicBrainzSync">
                    <Square class="h-4 w-4 text-red-500" />
                    <span>Stop</span>
                  </BaseButton>
                </div>

                <div v-if="mbJob && mbJob.phase !== 'idle'"
                  class="rounded-2xl border border-gemini-border bg-gemini-card p-4 space-y-2 text-xs">
                  <div class="flex items-center justify-between gap-2">
                    <span class="font-semibold text-gemini-text capitalize">
                      Status: {{ mbJob.phase }}
                    </span>
                    <span class="font-mono text-gemini-subtext">
                      {{ mbJob.processedArtists.toLocaleString() }} / {{ mbJob.totalArtists.toLocaleString() }} artists
                      &middot; {{ mbJob.relationsFound.toLocaleString() }} relations found
                    </span>
                  </div>
                  <div class="h-2 w-full overflow-hidden rounded-full bg-gemini-surface">
                    <div class="h-full rounded-full bg-gemini-blue transition-all duration-300"
                      :style="{ width: `${mbJob.totalArtists > 0 ? Math.min(100, Math.round((mbJob.processedArtists / mbJob.totalArtists) * 100)) : 0}%` }">
                    </div>
                  </div>
                  <p v-if="mbJob.currentArtist" class="truncate text-gemini-subtext">
                    Syncing: <span class="text-gemini-text">{{ mbJob.currentArtist }}</span>
                  </p>
                  <p v-if="mbJob.lastError" class="text-red-500">
                    Error: {{ mbJob.lastError }}
                  </p>
                </div>
              </section>

              <!-- Phase 4.1: Sound Level / ReplayGain Analysis -->
              <section class="rounded-3xl border border-gemini-border bg-gemini-surface/40 p-6 space-y-4">
                <div class="space-y-1">
                  <h3 class="text-base font-semibold tracking-tight text-gemini-text">
                    Sound Level &amp; ReplayGain Analysis (Phase 4.1)
                  </h3>
                  <p class="text-sm text-gemini-subtext">
                    Measures full-track <strong>EBU R128 loudness</strong> (ReplayGain 2.0, -18 LUFS reference) and <strong>True Peak</strong> via <code>ffmpeg</code> without modifying audio files, then computes album gain/peak and exposes them through the OpenSubsonic API for Amperfy and the web player.
                  </p>
                </div>

                <label class="inline-flex cursor-pointer items-center gap-2 text-xs text-gemini-text">
                  <input v-model="replayGainForce" type="checkbox" :disabled="replayGainJob?.running"
                    class="h-4 w-4 accent-gemini-blue" />
                  <span>Force re-measure all tracks (even if ReplayGain is already stored)</span>
                </label>

                <div class="flex flex-wrap items-center gap-3">
                  <BaseButton variant="primary" :disabled="replayGainJob?.running" @click="triggerReplayGainAnalysis">
                    <Volume2 class="h-4 w-4" />
                    <span>Analyze ReplayGain Levels</span>
                  </BaseButton>
                  <BaseButton v-if="replayGainJob?.running" variant="secondary" @click="cancelReplayGainAnalysis">
                    <Square class="h-4 w-4 text-red-500" />
                    <span>Stop</span>
                  </BaseButton>
                </div>

                <div v-if="replayGainJob && replayGainJob.phase !== 'idle'"
                  class="rounded-2xl border border-gemini-border bg-gemini-card p-4 space-y-2 text-xs">
                  <div class="flex items-center justify-between gap-2">
                    <span class="font-semibold text-gemini-text capitalize">
                      Status: {{ replayGainJob.phase.replace('_', ' ') }}
                    </span>
                    <span class="font-mono text-gemini-subtext">
                      {{ replayGainJob.processedTracks.toLocaleString() }} / {{ replayGainJob.totalTracks.toLocaleString() }} tracks
                      <template v-if="replayGainJob.albumsUpdated > 0">
                        &middot; {{ replayGainJob.albumsUpdated.toLocaleString() }} albums
                      </template>
                      <template v-if="replayGainJob.failedTracks > 0">
                        &middot; {{ replayGainJob.failedTracks }} failed
                      </template>
                    </span>
                  </div>
                  <div class="h-2 w-full overflow-hidden rounded-full bg-gemini-surface">
                    <div class="h-full rounded-full bg-gemini-blue transition-all duration-300"
                      :style="{ width: `${replayGainJob.totalTracks > 0 ? Math.min(100, Math.round((replayGainJob.processedTracks / replayGainJob.totalTracks) * 100)) : 0}%` }">
                    </div>
                  </div>
                  <p v-if="replayGainJob.currentTrack" class="truncate text-gemini-subtext">
                    Measuring: <span class="text-gemini-text">{{ replayGainJob.currentTrack }}</span>
                  </p>
                  <p v-if="replayGainJob.lastError" class="text-red-500">
                    Last error: {{ replayGainJob.lastError }}
                  </p>
                </div>
              </section>

              <!-- Phase 5a: Local Artwork Cache & Pre-Warm -->
              <section class="rounded-3xl border border-gemini-border bg-gemini-surface/40 p-6 space-y-4">
                <div class="space-y-1">
                  <h3 class="text-base font-semibold tracking-tight text-gemini-text">
                    Local Artwork Cache (Phase 5a)
                  </h3>
                  <p class="text-sm text-gemini-subtext">
                    Extracts embedded audio art and folder covers into content-addressed storage under <code>/app/data/artwork</code> (keeping <code>/media</code> read-only) and pre-warms resized JPEG thumbnails via <code>ffmpeg</code> for instant Web UI and Amperfy syncing.
                  </p>
                </div>

                <div v-if="artworkStats" class="grid grid-cols-2 gap-3 sm:grid-cols-4 text-xs">
                  <div class="rounded-xl border border-gemini-border bg-gemini-card p-3">
                    <div class="text-gemini-subtext">Cached Tracks</div>
                    <div class="mt-0.5 text-base font-semibold text-gemini-text">{{ artworkStats.cachedTracks.toLocaleString() }}</div>
                  </div>
                  <div class="rounded-xl border border-gemini-border bg-gemini-card p-3">
                    <div class="text-gemini-subtext">Cached Albums</div>
                    <div class="mt-0.5 text-base font-semibold text-gemini-text">{{ artworkStats.cachedAlbums.toLocaleString() }}</div>
                  </div>
                  <div class="rounded-xl border border-gemini-border bg-gemini-card p-3">
                    <div class="text-gemini-subtext">Unique Images</div>
                    <div class="mt-0.5 text-base font-semibold text-gemini-text">{{ artworkStats.uniqueBlobs.toLocaleString() }}</div>
                  </div>
                  <div class="rounded-xl border border-gemini-border bg-gemini-card p-3">
                    <div class="text-gemini-subtext">Original Store</div>
                    <div class="mt-0.5 text-base font-semibold text-gemini-text">{{ formatArtworkBytes(artworkStats.totalBlobBytes) }}</div>
                  </div>
                </div>

                <div class="flex flex-col gap-2">
                  <label class="inline-flex cursor-pointer items-center gap-2 text-xs text-gemini-text">
                    <input v-model="artworkPrewarm" type="checkbox" :disabled="artworkJob?.running"
                      class="h-4 w-4 accent-gemini-blue" />
                    <span>Pre-warm 256px &amp; 512px JPEG thumbnails with <code>ffmpeg</code> for fast Amperfy sync</span>
                  </label>
                  <label class="inline-flex cursor-pointer items-center gap-2 text-xs text-gemini-text">
                    <input v-model="artworkForce" type="checkbox" :disabled="artworkJob?.running"
                      class="h-4 w-4 accent-gemini-blue" />
                    <span>Force re-extract all tracks (preserves locked custom artwork)</span>
                  </label>
                </div>

                <div class="flex flex-wrap items-center gap-3">
                  <BaseButton variant="primary" :disabled="artworkJob?.running" @click="triggerArtworkExtraction">
                    <ImageIcon class="h-4 w-4" />
                    <span>Extract &amp; Cache Local Art</span>
                  </BaseButton>
                  <BaseButton v-if="artworkJob?.running" variant="secondary" @click="cancelArtworkExtraction">
                    <Square class="h-4 w-4 text-red-500" />
                    <span>Stop</span>
                  </BaseButton>
                </div>

                <div v-if="artworkJob && artworkJob.phase !== 'idle'"
                  class="rounded-2xl border border-gemini-border bg-gemini-card p-4 space-y-2 text-xs">
                  <div class="flex items-center justify-between gap-2">
                    <span class="font-semibold text-gemini-text capitalize">
                      Status: {{ artworkJob.phase }}
                    </span>
                    <span class="font-mono text-gemini-subtext">
                      {{ artworkJob.processedTracks.toLocaleString() }} / {{ artworkJob.totalTracks.toLocaleString() }} tracks
                      &middot; {{ artworkJob.extractedTracks.toLocaleString() }} extracted
                      &middot; {{ artworkJob.uniqueBlobsCreated.toLocaleString() }} new blobs
                      <template v-if="artworkJob.thumbnailsWarmed > 0">
                        &middot; {{ artworkJob.thumbnailsWarmed.toLocaleString() }} thumbs
                      </template>
                    </span>
                  </div>
                  <div class="h-2 w-full overflow-hidden rounded-full bg-gemini-surface">
                    <div class="h-full rounded-full bg-gemini-blue transition-all duration-300"
                      :style="{ width: `${artworkJob.totalTracks > 0 ? Math.min(100, Math.round((artworkJob.processedTracks / artworkJob.totalTracks) * 100)) : 0}%` }">
                    </div>
                  </div>
                  <p v-if="artworkJob.currentTrack" class="truncate text-gemini-subtext">
                    Extracting: <span class="text-gemini-text">{{ artworkJob.currentTrack }}</span>
                  </p>
                  <p v-if="artworkJob.lastError" class="text-red-500">
                    Error: {{ artworkJob.lastError }}
                  </p>
                </div>
              </section>

              <!-- Phase 5b: Online Artwork Fetcher -->
              <section class="rounded-3xl border border-gemini-border bg-gemini-surface/40 p-6 space-y-4">
                <div class="space-y-1">
                  <h3 class="text-base font-semibold tracking-tight text-gemini-text">
                    Online Artwork Fetcher (Phase 5b)
                  </h3>
                  <p class="text-sm text-gemini-subtext">
                    Searches <strong>Cover Art Archive</strong> (by MBID &amp; MusicBrainz release-group), <strong>iTunes</strong>, and <strong>Deezer</strong> for albums still missing art — plus optional artist portraits. Unfindable albums are logged for Phase 5.5 AI cover generation.
                  </p>
                </div>

                <div v-if="artworkLookupStats" class="grid grid-cols-2 gap-3 sm:grid-cols-5 text-xs">
                  <div class="rounded-xl border border-gemini-border bg-gemini-card p-3">
                    <div class="text-gemini-subtext">Albums Found</div>
                    <div class="mt-0.5 text-base font-semibold text-gemini-text">{{ artworkLookupStats.albumsFound.toLocaleString() }}</div>
                  </div>
                  <div class="rounded-xl border border-gemini-border bg-gemini-card p-3">
                    <div class="text-gemini-subtext">Cover Art Archive</div>
                    <div class="mt-0.5 text-base font-semibold text-gemini-text">{{ artworkLookupStats.bySource.coverartarchive.toLocaleString() }}</div>
                  </div>
                  <div class="rounded-xl border border-gemini-border bg-gemini-card p-3">
                    <div class="text-gemini-subtext">iTunes</div>
                    <div class="mt-0.5 text-base font-semibold text-gemini-text">{{ artworkLookupStats.bySource.itunes.toLocaleString() }}</div>
                  </div>
                  <div class="rounded-xl border border-gemini-border bg-gemini-card p-3">
                    <div class="text-gemini-subtext">Deezer</div>
                    <div class="mt-0.5 text-base font-semibold text-gemini-text">{{ artworkLookupStats.bySource.deezer.toLocaleString() }}</div>
                  </div>
                  <div class="rounded-xl border border-gemini-border bg-gemini-card p-3">
                    <div class="text-gemini-subtext">Unfindable (5.5)</div>
                    <div class="mt-0.5 text-base font-semibold text-gemini-text">{{ artworkLookupStats.albumsNotFound.toLocaleString() }}</div>
                  </div>
                </div>

                <div class="flex flex-col gap-2">
                  <label class="inline-flex cursor-pointer items-center gap-2 text-xs text-gemini-text">
                    <input v-model="artworkFetchIncludeArtists" type="checkbox" :disabled="artworkFetchJob?.running"
                      class="h-4 w-4 accent-gemini-blue" />
                    <span>Also fetch artist portraits from Deezer</span>
                  </label>
                  <label class="inline-flex cursor-pointer items-center gap-2 text-xs text-gemini-text">
                    <input v-model="artworkFetchForce" type="checkbox" :disabled="artworkFetchJob?.running"
                      class="h-4 w-4 accent-gemini-blue" />
                    <span>Retry previously unfindable albums &amp; artists</span>
                  </label>
                </div>

                <div class="flex flex-wrap items-center gap-3">
                  <BaseButton variant="primary" :disabled="artworkFetchJob?.running" @click="triggerArtworkFetch">
                    <Globe class="h-4 w-4" />
                    <span>Fetch Missing Artwork Online</span>
                  </BaseButton>
                  <BaseButton v-if="artworkFetchJob?.running" variant="secondary" @click="cancelArtworkFetch">
                    <Square class="h-4 w-4 text-red-500" />
                    <span>Stop</span>
                  </BaseButton>
                </div>

                <div v-if="artworkFetchJob && artworkFetchJob.phase !== 'idle'"
                  class="rounded-2xl border border-gemini-border bg-gemini-card p-4 space-y-2 text-xs">
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <span class="font-semibold text-gemini-text capitalize">
                      Status: {{ artworkFetchJob.phase.replace('_', ' ') }}
                    </span>
                    <span class="font-mono text-gemini-subtext">
                      <template v-if="artworkFetchJob.phase === 'fetching_artists'">
                        {{ artworkFetchJob.processedArtists.toLocaleString() }} / {{ artworkFetchJob.totalArtists.toLocaleString() }} artists
                        &middot; {{ artworkFetchJob.foundArtists.toLocaleString() }} found
                      </template>
                      <template v-else>
                        {{ artworkFetchJob.processedAlbums.toLocaleString() }} / {{ artworkFetchJob.totalAlbums.toLocaleString() }} albums
                        &middot; {{ artworkFetchJob.foundAlbums.toLocaleString() }} found
                        &middot; {{ artworkFetchJob.notFoundAlbums.toLocaleString() }} not found
                      </template>
                    </span>
                  </div>
                  <div class="h-2 w-full overflow-hidden rounded-full bg-gemini-surface">
                    <div class="h-full rounded-full bg-gemini-blue transition-all duration-300"
                      :style="{
                        width: `${artworkFetchJob.phase === 'fetching_artists'
                          ? (artworkFetchJob.totalArtists > 0 ? Math.min(100, Math.round((artworkFetchJob.processedArtists / artworkFetchJob.totalArtists) * 100)) : 0)
                          : (artworkFetchJob.totalAlbums > 0 ? Math.min(100, Math.round((artworkFetchJob.processedAlbums / artworkFetchJob.totalAlbums) * 100)) : 0)}%`,
                      }">
                    </div>
                  </div>
                  <p v-if="artworkFetchJob.currentItem" class="truncate text-gemini-subtext">
                    Searching: <span class="text-gemini-text">{{ artworkFetchJob.currentItem }}</span>
                  </p>
                  <p v-if="artworkFetchJob.lastError" class="text-red-500">
                    Error: {{ artworkFetchJob.lastError }}
                  </p>
                </div>
              </section>

              <!-- Phase 5.5: Local AI Cover Art Generator & Searchable Gallery -->
              <section class="rounded-3xl border border-gemini-border bg-gemini-surface/40 p-6 space-y-4">
                <div class="flex flex-wrap items-start justify-between gap-3">
                  <div class="space-y-1">
                    <h3 class="text-base font-semibold tracking-tight text-gemini-text">
                      AI Cover Art Generator (Phase 5.5)
                    </h3>
                    <p class="text-sm text-gemini-subtext">
                      Two-pass VRAM-safe pipeline: <strong>Ollama</strong> writes a textless scene prompt from album metadata, mood, and acoustics, then unloads so your local <strong>Python Diffusers + Pillow</strong> service renders 1024&times;1024 art with crisp typography, a subtle corner <code>✦ AI</code> badge, and embedded EXIF provenance.
                    </p>
                  </div>
                  <BaseButton variant="secondary" :disabled="checkingCoverGenHealth" @click="checkCoverGenHealth">
                    <RefreshCw class="h-4 w-4" :class="{ 'animate-spin': checkingCoverGenHealth }" />
                    <span>Check GPU Service</span>
                  </BaseButton>
                </div>

                <div v-if="coverGenHealth"
                  class="rounded-xl border px-4 py-2.5 text-xs flex flex-wrap items-center justify-between gap-2"
                  :class="coverGenHealth.online
                    ? 'border-emerald-500/30 bg-emerald-500/10 text-gemini-text'
                    : 'border-amber-500/30 bg-amber-500/10 text-gemini-text'">
                  <div class="flex items-center gap-2">
                    <span class="h-2 w-2 rounded-full"
                      :class="coverGenHealth.online ? 'bg-emerald-500' : 'bg-amber-500'"></span>
                    <span v-if="coverGenHealth.online">
                      <strong>Connected</strong> &middot; {{ coverGenHealth.gpuName || 'CPU' }}
                      <template v-if="coverGenHealth.vramTotalMb">
                        ({{ Math.round(coverGenHealth.vramTotalMb / 1024) }} GB VRAM)
                      </template>
                      &middot; <code>{{ coverGenHealth.model }}</code>
                    </span>
                    <span v-else>
                      <strong>Generator offline</strong> ({{ coverGenHealth.error || 'unreachable' }}) — run
                      <code>services/cover-gen/.venv/bin/python services/cover-gen/server.py</code> on the host.
                    </span>
                  </div>
                  <span class="font-mono text-gemini-subtext">{{ aiArtCount.toLocaleString() }} AI covers stored</span>
                </div>

                <div class="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div class="space-y-1">
                    <label class="text-xs font-medium text-gemini-subtext">Batch Limit (optional — leave blank for all unfindable)</label>
                    <BaseInput v-model="aiArtLimit" placeholder="e.g. 5 for a quick test, or blank for all" />
                  </div>
                  <div class="flex flex-col justify-end gap-2 text-xs text-gemini-text">
                    <label class="inline-flex cursor-pointer items-center gap-2">
                      <input v-model="aiArtOverlayText" type="checkbox" :disabled="aiArtJob?.running"
                        class="h-4 w-4 accent-gemini-blue" />
                      <span>Overlay album title &amp; artist typography (Pillow)</span>
                    </label>
                    <label class="inline-flex cursor-pointer items-center gap-2">
                      <input v-model="aiArtWatermark" type="checkbox" :disabled="aiArtJob?.running"
                        class="h-4 w-4 accent-gemini-blue" />
                      <span>Stamp subtle bottom-right <code>✦ AI</code> corner badge</span>
                    </label>
                    <label class="inline-flex cursor-pointer items-center gap-2">
                      <input v-model="aiArtForce" type="checkbox" :disabled="aiArtJob?.running"
                        class="h-4 w-4 accent-gemini-blue" />
                      <span>Also regenerate existing unlocked AI covers</span>
                    </label>
                  </div>
                </div>

                <div class="flex flex-wrap items-center gap-3">
                  <BaseButton variant="primary" :disabled="aiArtJob?.running" @click="triggerAiArtGeneration">
                    <Wand2 class="h-4 w-4" />
                    <span>Generate Missing AI Covers</span>
                  </BaseButton>
                  <BaseButton v-if="aiArtJob?.running" variant="secondary" @click="cancelAiArtGeneration">
                    <Square class="h-4 w-4 text-red-500" />
                    <span>Stop</span>
                  </BaseButton>
                  <BaseButton variant="secondary" @click="toggleAiGallery">
                    <Search class="h-4 w-4" />
                    <span>{{ showAiGallery ? 'Hide AI Art Gallery' : `Browse & Search AI Art (${aiArtCount})` }}</span>
                  </BaseButton>
                </div>

                <div v-if="aiArtJob && aiArtJob.phase !== 'idle'"
                  class="rounded-2xl border border-gemini-border bg-gemini-card p-4 space-y-2 text-xs">
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <span class="font-semibold text-gemini-text capitalize">
                      Status: {{ aiArtJob.phase.replace('_', ' ') }}
                    </span>
                    <span class="font-mono text-gemini-subtext">
                      Prompts {{ aiArtJob.promptsGenerated.toLocaleString() }} / {{ aiArtJob.totalAlbums.toLocaleString() }}
                      &middot; Images {{ aiArtJob.imagesGenerated.toLocaleString() }} / {{ aiArtJob.totalAlbums.toLocaleString() }}
                      <template v-if="aiArtJob.failedAlbums > 0">
                        &middot; {{ aiArtJob.failedAlbums }} failed
                      </template>
                    </span>
                  </div>
                  <div class="h-2 w-full overflow-hidden rounded-full bg-gemini-surface">
                    <div class="h-full rounded-full bg-gemini-blue transition-all duration-300"
                      :style="{
                        width: `${aiArtJob.totalAlbums > 0
                          ? Math.min(100, Math.round(((aiArtJob.phase === 'generating_prompts' ? aiArtJob.promptsGenerated : aiArtJob.imagesGenerated) / aiArtJob.totalAlbums) * 100))
                          : 0}%`,
                      }">
                    </div>
                  </div>
                  <p v-if="aiArtJob.currentAlbum" class="truncate text-gemini-subtext">
                    {{ aiArtJob.phase === 'generating_prompts' ? 'Directing prompt' : 'Rendering cover' }}:
                    <span class="text-gemini-text">{{ aiArtJob.currentAlbum }}</span>
                  </p>
                  <p v-if="aiArtJob.lastError" class="text-red-500">
                    Error: {{ aiArtJob.lastError }}
                  </p>
                </div>

                <!-- Searchable AI-Generated Art Gallery -->
                <div v-if="showAiGallery" class="space-y-3 rounded-2xl border border-gemini-border bg-gemini-card p-4">
                  <div class="flex flex-wrap items-center gap-2">
                    <div class="flex-1 min-w-52">
                      <BaseInput v-model="aiGalleryQuery"
                        placeholder="Search AI covers by artist, album, style, or prompt..."
                        @keyup.enter="loadAiGallery" />
                    </div>
                    <BaseButton variant="secondary" :disabled="loadingAiGallery" @click="loadAiGallery">
                      <Search class="h-4 w-4" />
                      <span>Search</span>
                    </BaseButton>
                    <span class="text-xs font-mono text-gemini-subtext">
                      {{ aiGalleryTotal.toLocaleString() }} {{ aiGalleryTotal === 1 ? 'cover' : 'covers' }}
                    </span>
                  </div>

                  <div v-if="loadingAiGallery" class="py-6 text-center text-xs text-gemini-subtext">
                    Loading AI-generated covers...
                  </div>
                  <div v-else-if="aiGalleryItems.length === 0" class="py-6 text-center text-xs text-gemini-subtext">
                    No AI-generated covers match your search yet.
                  </div>
                  <div v-else class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 max-h-[32rem] overflow-y-auto pr-1">
                    <div v-for="item in aiGalleryItems" :key="item.albumId"
                      class="flex flex-col gap-2.5 rounded-xl border border-gemini-border bg-gemini-surface/30 p-3 hover:border-gemini-blue transition-all">
                      <div class="flex gap-3 cursor-pointer" @click="openAiArtPreview(item)">
                        <div class="relative h-20 w-20 shrink-0 overflow-hidden rounded-lg border border-gemini-border bg-gemini-card">
                          <img v-if="item.sampleFileId"
                            :src="`/api/audio/${item.sampleFileId}/art?size=256&v=${item.blobHash.slice(0, 8)}`"
                            :alt="item.album" class="h-full w-full object-cover" />
                          <span class="absolute bottom-1 right-1 rounded-full bg-black/70 px-1.5 py-0.5 text-[9px] font-semibold text-white">
                            AI
                          </span>
                        </div>
                        <div class="min-w-0 flex-1 space-y-0.5">
                          <div class="truncate text-xs font-semibold text-gemini-text" :title="item.album">{{ item.album }}</div>
                          <div class="truncate text-[11px] text-gemini-subtext" :title="item.artist">{{ item.artist }}</div>
                          <div v-if="item.style" class="text-[10px] font-mono text-gemini-blue">{{ item.style }}</div>
                          <p class="line-clamp-2 text-[11px] text-gemini-subtext" :title="item.prompt">{{ item.prompt }}</p>
                        </div>
                      </div>
                      <div class="flex flex-wrap items-center gap-1.5 pt-1 border-t border-gemini-border/60">
                        <BaseButton variant="secondary"
                          :disabled="busyAiAlbumId === item.albumId"
                          @click="regenerateSingleAiAlbum(item)">
                          <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': busyAiAlbumId === item.albumId }" />
                          <span>Regenerate</span>
                        </BaseButton>
                        <label class="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-gemini-border bg-gemini-card px-3 py-1.5 text-xs font-medium text-gemini-text hover:border-gemini-blue transition-all">
                          <Upload class="h-3.5 w-3.5" />
                          <span>Replace</span>
                          <input type="file" accept="image/*" class="hidden"
                            :disabled="busyAiAlbumId === item.albumId"
                            @change="(e) => uploadReplacementCover(item, e)" />
                        </label>
                        <BaseButton variant="secondary"
                          :disabled="busyAiAlbumId === item.albumId"
                          @click="removeSingleAiAlbum(item)">
                          <Trash2 class="h-3.5 w-3.5 text-red-500" />
                        </BaseButton>
                      </div>
                    </div>
                  </div>
                </div>
                <!-- Large Cover Art + Full Prompt Popup -->
                <ModalShell v-if="selectedAiArtItem" :title="selectedAiArtItem.album" @close="closeAiArtPreview">
                  <template #header>
                    <div class="min-w-0">
                      <h2 class="truncate text-lg font-semibold tracking-tight text-gemini-text">
                        {{ selectedAiArtItem.album }}
                      </h2>
                      <p class="truncate text-sm text-gemini-subtext">
                        {{ selectedAiArtItem.artist }}
                      </p>
                    </div>
                  </template>
                  <template #body>
                    <div class="grid grid-cols-1 gap-6 md:grid-cols-2">
                      <div class="relative aspect-square w-full overflow-hidden rounded-2xl border border-gemini-border bg-gemini-surface">
                        <img v-if="selectedAiArtItem.sampleFileId"
                          :src="`/api/audio/${selectedAiArtItem.sampleFileId}/art?v=${selectedAiArtItem.blobHash.slice(0, 8)}`"
                          :alt="selectedAiArtItem.album"
                          class="h-full w-full object-cover" />
                      </div>
                      <div class="flex flex-col justify-between gap-4 text-xs">
                        <div class="space-y-3">
                          <div class="flex flex-wrap gap-1.5 font-mono text-[11px] text-gemini-subtext">
                            <span v-if="selectedAiArtItem.style" class="rounded-lg bg-gemini-surface px-2.5 py-1 text-gemini-blue">
                              style: {{ selectedAiArtItem.style }}
                            </span>
                            <span v-if="selectedAiArtItem.imageModel" class="rounded-lg bg-gemini-surface px-2.5 py-1">
                              {{ selectedAiArtItem.imageModel }}
                            </span>
                            <span v-if="selectedAiArtItem.llmModel" class="rounded-lg bg-gemini-surface px-2.5 py-1">
                              LLM: {{ selectedAiArtItem.llmModel }}
                            </span>
                            <span v-if="selectedAiArtItem.seed !== null" class="rounded-lg bg-gemini-surface px-2.5 py-1">
                              seed: {{ selectedAiArtItem.seed }}
                            </span>
                          </div>

                          <div class="space-y-1.5">
                            <label class="block text-xs font-medium text-gemini-text">
                              Full Scene Prompt (editable for regeneration)
                            </label>
                            <textarea v-model="selectedAiPromptDraft" rows="7"
                              class="w-full rounded-xl border border-gemini-border bg-gemini-surface/40 p-3 text-xs leading-relaxed text-gemini-text focus:border-gemini-blue focus:outline-none"></textarea>
                          </div>
                        </div>

                        <div class="flex flex-wrap items-center gap-2 pt-3 border-t border-gemini-border">
                          <BaseButton variant="primary"
                            :disabled="busyAiAlbumId === selectedAiArtItem.albumId"
                            @click="regenerateSingleAiAlbum(selectedAiArtItem, selectedAiPromptDraft)">
                            <Wand2 class="h-3.5 w-3.5" />
                            <span>Regenerate with Prompt</span>
                          </BaseButton>
                          <BaseButton variant="secondary"
                            :disabled="busyAiAlbumId === selectedAiArtItem.albumId"
                            @click="regenerateSingleAiAlbum(selectedAiArtItem)">
                            <RefreshCw class="h-3.5 w-3.5" :class="{ 'animate-spin': busyAiAlbumId === selectedAiArtItem.albumId }" />
                            <span>New Ollama Prompt</span>
                          </BaseButton>
                          <label class="inline-flex cursor-pointer items-center gap-1.5 rounded-xl border border-gemini-border bg-gemini-card px-3 py-2 text-xs font-medium text-gemini-text hover:border-gemini-blue transition-all">
                            <Upload class="h-3.5 w-3.5" />
                            <span>Replace</span>
                            <input type="file" accept="image/*" class="hidden"
                              :disabled="busyAiAlbumId === selectedAiArtItem.albumId"
                              @change="(e) => selectedAiArtItem && uploadReplacementCover(selectedAiArtItem, e)" />
                          </label>
                          <BaseButton variant="secondary"
                            :disabled="busyAiAlbumId === selectedAiArtItem.albumId"
                            @click="removeSingleAiAlbum(selectedAiArtItem)">
                            <Trash2 class="h-3.5 w-3.5 text-red-500" />
                            <span>Remove</span>
                          </BaseButton>
                        </div>
                      </div>
                    </div>
                  </template>
                </ModalShell>
              </section>

              <!-- Phase 7.1: Vocal / Instrumental Detection (Essentia Sidecar) -->
              <section class="rounded-3xl border border-gemini-border bg-gemini-surface/40 p-6 space-y-5">
                <div class="flex flex-wrap items-start justify-between gap-3">
                  <div class="space-y-1">
                    <h3 class="text-base font-semibold tracking-tight text-gemini-text flex items-center gap-2">
                      <Mic class="h-4 w-4 text-gemini-blue" />
                      Vocal / Instrumental Detection (Phase 7.1)
                    </h3>
                    <p class="text-sm text-gemini-subtext">
                      Classifies each track as <strong>Vocals</strong> or <strong>Instrumental</strong> using the on-demand <strong>Essentia</strong> Docker sidecar (<code>voice_instrumental-discogs-effnet-1</code>). Powers <code>vocals:no</code> / <code>vocals:yes</code> search and keeps Instant Playlists seeded from instrumental tracks strictly instrumental.
                    </p>
                  </div>
                  <BaseButton variant="secondary" :disabled="checkingVocalHealth" @click="checkVocalSidecarHealth">
                    <RefreshCw class="h-4 w-4" :class="{ 'animate-spin': checkingVocalHealth }" />
                    <span>Check Sidecar</span>
                  </BaseButton>
                </div>

                <!-- Sidecar Health Banner -->
                <div v-if="vocalHealth"
                  class="rounded-2xl border border-gemini-border bg-gemini-card px-4 py-3 text-xs space-y-1.5">
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <div class="flex items-center gap-2">
                      <span class="h-2.5 w-2.5 rounded-full" :class="vocalHealth.online ? 'bg-green-500' : 'bg-red-500'"></span>
                      <span class="font-semibold text-gemini-text">
                        {{ vocalHealth.online ? 'Sidecar Online' : 'Sidecar Offline' }}
                      </span>
                      <span v-if="vocalHealth.model" class="font-mono text-gemini-subtext">
                        {{ vocalHealth.model }}
                      </span>
                    </div>
                    <span class="font-mono text-gemini-subtext">{{ vocalHealth.url }}</span>
                  </div>
                  <p v-if="!vocalHealth.online" class="text-gemini-subtext">
                    Start on demand with:
                    <code class="rounded bg-gemini-surface px-1.5 py-0.5 font-mono text-gemini-text">docker compose --profile vocal-analysis up -d</code>
                    (stop afterwards with <code class="rounded bg-gemini-surface px-1.5 py-0.5 font-mono text-gemini-text">docker compose --profile vocal-analysis stop vocal-analyzer</code>).
                  </p>
                </div>

                <label class="inline-flex cursor-pointer items-center gap-2 text-xs text-gemini-text">
                  <input v-model="vocalForce" type="checkbox" :disabled="vocalJob?.running"
                    class="h-4 w-4 accent-gemini-blue" />
                  <span>Force re-analyze all tracks (even if already classified)</span>
                </label>

                <div class="flex flex-wrap items-center gap-3">
                  <BaseButton variant="primary" :disabled="vocalJob?.running" @click="triggerVocalAnalysis">
                    <Mic class="h-4 w-4" />
                    <span>Analyze Vocals / Instrumental</span>
                  </BaseButton>
                  <BaseButton v-if="vocalJob?.running" variant="secondary" @click="cancelVocalAnalysis">
                    <Square class="h-4 w-4 text-red-500" />
                    <span>Stop</span>
                  </BaseButton>
                </div>

                <div v-if="vocalJob && vocalJob.phase !== 'idle'"
                  class="rounded-2xl border border-gemini-border bg-gemini-card p-4 space-y-2 text-xs">
                  <div class="flex flex-wrap items-center justify-between gap-2">
                    <span class="font-semibold text-gemini-text capitalize">
                      Status: {{ vocalJob.phase.replace('_', ' ') }}
                    </span>
                    <span class="font-mono text-gemini-subtext">
                      {{ vocalJob.processedTracks.toLocaleString() }} / {{ vocalJob.totalTracks.toLocaleString() }} tracks
                      &middot; {{ vocalJob.vocalCount.toLocaleString() }} vocals
                      &middot; {{ vocalJob.instrumentalCount.toLocaleString() }} instrumental
                      <template v-if="vocalJob.failedTracks > 0">
                        &middot; {{ vocalJob.failedTracks }} failed
                      </template>
                    </span>
                  </div>
                  <div class="h-2 w-full overflow-hidden rounded-full bg-gemini-surface">
                    <div class="h-full rounded-full bg-gemini-blue transition-all duration-300"
                      :style="{ width: `${vocalJob.totalTracks > 0 ? Math.min(100, Math.round((vocalJob.processedTracks / vocalJob.totalTracks) * 100)) : 0}%` }">
                    </div>
                  </div>
                  <p v-if="vocalJob.currentTrack" class="truncate text-gemini-subtext">
                    Analyzing: <span class="text-gemini-text">{{ vocalJob.currentTrack }}</span>
                  </p>
                  <p v-if="vocalJob.lastError" class="text-red-500">
                    {{ vocalJob.lastError }}
                  </p>
                </div>
              </section>

              <!-- Missing Cover Art Audit -->
              <section class="rounded-3xl border border-gemini-border bg-gemini-surface/40 p-6 space-y-4">
                <div class="flex flex-wrap items-center justify-between gap-3">
                  <div class="space-y-1">
                    <h3 class="text-base font-semibold tracking-tight text-gemini-text">
                      Missing Album Cover Art
                    </h3>
                    <p class="text-sm text-gemini-subtext">
                      Tracks both embedded audio cover art and folder images (<code>cover.jpg</code> / <code>folder.jpg</code>), plus MusicBrainz release IDs for future artwork lookup.
                    </p>
                  </div>
                  <BaseButton variant="secondary" @click="toggleMissingArtList">
                    <ImageOff class="h-4 w-4" />
                    <span>{{ showMissingArt ? 'Hide Missing Art' : 'Inspect Missing Art' }}</span>
                  </BaseButton>
                </div>

                <div v-if="showMissingArt" class="overflow-hidden rounded-xl border border-gemini-border bg-gemini-card">
                  <div v-if="loadingMissingArt" class="p-4 text-xs text-gemini-subtext">Loading missing cover art list...</div>
                  <div v-else-if="missingArtAlbums.length === 0" class="p-4 text-xs text-gemini-subtext">
                    No scanned albums are missing cover art (run "Scan Tags, Art &amp; Gain Only" first if you haven't scanned yet).
                  </div>
                  <div v-else class="max-h-72 divide-y divide-gemini-border overflow-y-auto text-xs">
                    <div v-for="item in missingArtAlbums" :key="item.sampleFileId"
                      class="flex items-center justify-between gap-3 px-4 py-2.5">
                      <div class="min-w-0">
                        <div class="truncate font-medium text-gemini-text">{{ item.artist }} — {{ item.album }}</div>
                        <div class="truncate font-mono text-[11px] text-gemini-subtext">{{ item.folder }}</div>
                      </div>
                      <div class="flex shrink-0 items-center gap-3">
                        <div class="text-right font-mono text-gemini-subtext">
                          <div>{{ item.trackCount }} {{ item.trackCount === 1 ? 'track' : 'tracks' }}</div>
                          <div v-if="item.mbReleaseId" class="text-[10px] text-gemini-blue">MBID ready</div>
                        </div>
                        <BaseButton variant="secondary"
                          :disabled="fetchingSingleAlbumId === item.sampleFileId"
                          @click="fetchSingleMissingAlbum(item)">
                          <Globe class="h-3.5 w-3.5" />
                          <span>{{ fetchingSingleAlbumId === item.sampleFileId ? 'Fetching...' : 'Fetch' }}</span>
                        </BaseButton>
                      </div>
                    </div>
                  </div>
                </div>
              </section>
            </div>

            <div v-else-if="activeCategory === 'system'" class="space-y-4">
              <h2 class="text-xl font-semibold text-gemini-text">System & Hardware</h2>
              <p class="text-sm text-gemini-subtext">Monitor local Ollama LLM execution and GPU performance.</p>
            </div>

            <div v-else-if="activeCategory === 'account'" class="space-y-6">
              <div>
                <h2 class="text-xl font-semibold text-gemini-text">Account & Security</h2>
                <p class="text-sm text-gemini-subtext">Manage mobile music API accounts for yourself and your family.</p>
              </div>

              <section class="rounded-3xl border border-gemini-border bg-gemini-surface/40 p-6 space-y-5">
                <div class="space-y-1">
                  <h3 class="text-base font-semibold tracking-tight text-gemini-text">
                    OpenSubsonic Music API (iOS / CarPlay)
                  </h3>
                  <p class="text-sm text-gemini-subtext">
                    Create separate accounts for family members to use with <strong>Amperfy</strong>, <strong>play:Sub</strong>, or <strong>SubStreamer</strong> over Tailscale. Everyone shares the same music library while keeping their own playlists, star ratings, and listening history. Playlists marked <strong>Public</strong> are visible (read-only) to all accounts.
                  </p>
                </div>

                <p v-if="subsonicError" role="alert"
                  class="rounded-xl border border-red-500/30 bg-red-500/10 px-4 py-2.5 text-sm text-red-500">
                  {{ subsonicError }}
                </p>
                <p v-if="subsonicNotice"
                  class="rounded-xl border border-gemini-blue/30 bg-gemini-blue/10 px-4 py-2.5 text-sm text-gemini-blue">
                  {{ subsonicNotice }}
                </p>

                <div class="rounded-xl border border-gemini-border bg-gemini-card px-4 py-3 text-xs space-y-1">
                  <div class="font-medium text-gemini-subtext">Server URL for iOS apps</div>
                  <div class="font-mono text-sm text-gemini-text break-all">{{ serverOrigin }}</div>
                  <div class="text-gemini-subtext">
                    Enter your Tailscale URL (without <code>/rest</code> — the app appends <code>/rest/...</code> automatically).
                  </div>
                </div>

                <!-- Existing Accounts -->
                <div class="space-y-2">
                  <div class="text-xs font-semibold uppercase tracking-wider text-gemini-subtext">
                    Music API Users ({{ subsonicAccountsList.length }})
                  </div>

                  <div v-if="subsonicAccountsList.length === 0"
                    class="rounded-xl border border-dashed border-gemini-border bg-gemini-card p-4 text-center text-sm text-gemini-subtext">
                    No OpenSubsonic accounts yet. Add your primary account below to enable mobile playback.
                  </div>

                  <div v-else class="divide-y divide-gemini-border overflow-hidden rounded-xl border border-gemini-border bg-gemini-card">
                    <div v-for="acc in subsonicAccountsList" :key="acc.id" class="p-4">
                      <template v-if="editingSubsonicId === acc.id">
                        <div class="space-y-3">
                          <div class="grid gap-3 sm:grid-cols-2">
                            <BaseInput v-model="editSubsonicUsername" placeholder="Username" aria-label="Edit username" />
                            <div class="flex items-center gap-2">
                              <BaseInput v-model="editSubsonicPassword"
                                :type="showEditSubsonicPassword ? 'text' : 'password'"
                                placeholder="Password" aria-label="Edit password" class="flex-1" />
                              <BaseButton variant="secondary"
                                :aria-label="showEditSubsonicPassword ? 'Hide password' : 'Show password'"
                                @click="showEditSubsonicPassword = !showEditSubsonicPassword">
                                <EyeOff v-if="showEditSubsonicPassword" class="h-4 w-4" />
                                <Eye v-else class="h-4 w-4" />
                              </BaseButton>
                              <BaseButton variant="secondary" title="Generate random password"
                                @click="editSubsonicPassword = randomPassword(); showEditSubsonicPassword = true">
                                <KeyRound class="h-4 w-4" />
                              </BaseButton>
                            </div>
                          </div>
                          <div class="flex flex-wrap items-center justify-between gap-3">
                            <div class="flex flex-wrap items-center gap-4 text-xs text-gemini-text">
                              <label class="inline-flex cursor-pointer items-center gap-2">
                                <input v-model="editSubsonicEnabled" type="checkbox" class="h-4 w-4 accent-gemini-blue" />
                                <span>Enabled</span>
                              </label>
                              <label class="inline-flex cursor-pointer items-center gap-2">
                                <input v-model="editSubsonicIsAdmin" type="checkbox" class="h-4 w-4 accent-gemini-blue" />
                                <span>Admin (can trigger scans)</span>
                              </label>
                            </div>
                            <div class="flex items-center gap-2">
                              <BaseButton variant="primary" @click="saveEditSubsonicAccount">
                                <Check class="h-4 w-4" />
                                <span>Save</span>
                              </BaseButton>
                              <BaseButton variant="secondary" @click="editingSubsonicId = null">
                                <X class="h-4 w-4" />
                              </BaseButton>
                            </div>
                          </div>
                        </div>
                      </template>

                      <template v-else>
                        <div class="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                          <div class="min-w-0 space-y-1">
                            <div class="flex flex-wrap items-center gap-2">
                              <span class="font-medium text-gemini-text">{{ acc.username }}</span>
                              <span v-if="acc.isOwner"
                                class="rounded-full bg-gemini-blue/10 px-2 py-0.5 text-[11px] font-medium text-gemini-blue">
                                Web Library Owner
                              </span>
                              <span v-if="acc.isAdmin"
                                class="inline-flex items-center gap-1 rounded-full bg-gemini-surface px-2 py-0.5 text-[11px] font-medium text-gemini-text">
                                <Shield class="h-3 w-3 text-gemini-blue" />
                                Admin
                              </span>
                              <span v-if="!acc.enabled"
                                class="rounded-full bg-red-500/10 px-2 py-0.5 text-[11px] font-medium text-red-500">
                                Disabled
                              </span>
                              <span v-if="acc.envManaged"
                                class="rounded-full bg-gemini-surface px-2 py-0.5 text-[11px] font-medium text-gemini-subtext">
                                Env Var
                              </span>
                            </div>
                            <p class="text-xs text-gemini-subtext">
                              {{ acc.isOwner
                                ? 'Synced with your WolfDrive web playlists, star ratings, and history.'
                                : 'Separate personal playlists, star ratings, and listening history.' }}
                            </p>
                          </div>

                          <div v-if="!acc.envManaged" class="flex flex-wrap items-center gap-2 shrink-0">
                            <BaseButton variant="secondary" @click="toggleSubsonicAccountEnabled(acc)">
                              {{ acc.enabled ? 'Disable' : 'Enable' }}
                            </BaseButton>
                            <BaseButton variant="secondary" aria-label="Edit account" title="Edit account"
                              @click="startEditSubsonicAccount(acc)">
                              <Pencil class="h-4 w-4" />
                            </BaseButton>
                            <template v-if="deletingSubsonicId === acc.id">
                              <BaseButton variant="primary" @click="confirmDeleteSubsonicAccount(acc.id)">
                                Confirm
                              </BaseButton>
                              <BaseButton variant="secondary" @click="deletingSubsonicId = null">
                                Cancel
                              </BaseButton>
                            </template>
                            <BaseButton v-else variant="secondary" aria-label="Delete account" title="Delete account"
                              @click="deletingSubsonicId = acc.id">
                              <Trash2 class="h-4 w-4 text-red-500" />
                            </BaseButton>
                          </div>
                        </div>
                      </template>
                    </div>
                  </div>
                </div>

                <!-- Add New User Form -->
                <form class="space-y-4 border-t border-gemini-border pt-5" @submit.prevent="handleCreateSubsonicAccount">
                  <div class="text-xs font-semibold uppercase tracking-wider text-gemini-subtext">
                    Add Music API User
                  </div>
                  <div class="grid gap-4 sm:grid-cols-2">
                    <label class="block space-y-1.5 text-sm font-medium text-gemini-text">
                      <span>Username</span>
                      <BaseInput v-model="newSubsonicUsername" placeholder="e.g. doug, sarah, alex" />
                    </label>
                    <label class="block space-y-1.5 text-sm font-medium text-gemini-text">
                      <span>Password</span>
                      <div class="flex items-center gap-2">
                        <BaseInput v-model="newSubsonicPassword"
                          :type="showNewSubsonicPassword ? 'text' : 'password'"
                          placeholder="Set a password"
                          class="flex-1" />
                        <BaseButton variant="secondary"
                          :aria-label="showNewSubsonicPassword ? 'Hide password' : 'Show password'"
                          @click="showNewSubsonicPassword = !showNewSubsonicPassword">
                          <EyeOff v-if="showNewSubsonicPassword" class="h-4 w-4" />
                          <Eye v-else class="h-4 w-4" />
                        </BaseButton>
                        <BaseButton variant="secondary" title="Generate random password"
                          @click="newSubsonicPassword = randomPassword(); showNewSubsonicPassword = true">
                          <KeyRound class="h-4 w-4" />
                        </BaseButton>
                      </div>
                    </label>
                  </div>

                  <div class="flex flex-wrap items-center justify-between gap-4">
                    <div class="flex flex-wrap items-center gap-5 text-xs text-gemini-text">
                      <label class="inline-flex cursor-pointer items-center gap-2">
                        <input v-model="newSubsonicLinkOwner" type="checkbox" class="h-4 w-4 accent-gemini-blue" />
                        <span>Link to main WolfDrive web playlists &amp; ratings</span>
                      </label>
                      <label class="inline-flex cursor-pointer items-center gap-2">
                        <input v-model="newSubsonicIsAdmin" type="checkbox" class="h-4 w-4 accent-gemini-blue" />
                        <span>Admin (can trigger scans)</span>
                      </label>
                    </div>
                    <BaseButton type="submit" variant="primary"
                      :disabled="creatingSubsonicAccount || !newSubsonicUsername.trim() || !newSubsonicPassword">
                      <UserPlus class="h-4 w-4" />
                      <span>Add User</span>
                    </BaseButton>
                  </div>
                </form>
              </section>
            </div>

          </div>
        </section>

      </div>
    </main>
  </div>
</template>