import { afterEach, expect, mock, spyOn, test } from 'bun:test'
import { createRenderer, defineComponent, h, nextTick, ref } from 'vue'
import type { MediaFile } from '../types/media'

type HowlOptions = {
    onplay: () => void
    onpause: () => void
    onend: () => void
}

class FakeHowl {
    static instances: FakeHowl[] = []
    playingState = false
    unloaded = false
    constructor(public options: HowlOptions) { FakeHowl.instances.push(this) }
    play() { this.playingState = true; this.options.onplay() }
    pause() { this.playingState = false; this.options.onpause() }
    playing() { return this.playingState }
    unload() { this.unloaded = true }
    duration() { return 100 }
    seek() { return 0 }
    volume() {}
}

mock.module('howler', () => ({ Howl: FakeHowl }))
const { provideMusicPlayer, useMusicPlayer } = await import('./useMusicPlayer')

type TestNode = { children: TestNode[]; parent?: TestNode }
const renderer = createRenderer<TestNode, TestNode>({
    createElement: () => ({ children: [] }),
    createText: () => ({ children: [] }),
    createComment: () => ({ children: [] }),
    setText: () => {},
    setElementText: () => {},
    parentNode: node => node.parent ?? null,
    nextSibling: node => {
        const siblings = node.parent?.children
        return siblings ? siblings[siblings.indexOf(node) + 1] ?? null : null
    },
    insert: (node, parent) => { node.parent = parent; parent.children.push(node) },
    remove: node => {
        if (node.parent) {
            const index = node.parent.children.indexOf(node)
            if (index >= 0) node.parent.children.splice(index, 1)
            node.parent = undefined
        }
    },
    patchProp: () => {},
})

const originalRaf = globalThis.requestAnimationFrame
const originalCancelRaf = globalThis.cancelAnimationFrame
afterEach(() => {
    globalThis.requestAnimationFrame = originalRaf
    globalThis.cancelAnimationFrame = originalCancelRaf
    mock.restore()
    FakeHowl.instances = []
})

function track(id: string): MediaFile {
    return {
        id, filename: `${id}.mp3`, relativePath: `${id}.mp3`, extension: 'mp3',
        mimeType: 'audio/mpeg', mediaCategory: 'audio', categoryId: null,
        categorySource: null, sizeBytes: 1, mtimeMs: 0,
    }
}

test('playback and queue survive music view unmount and are shared on return', async () => {
    globalThis.requestAnimationFrame = () => 1
    globalThis.cancelAnimationFrame = () => {}
    spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ playCount: 1, lastPlayedAt: '2026-01-01' }))

    const showMusicView = ref(true)
    let player: ReturnType<typeof provideMusicPlayer> | undefined
    let viewPlayer: ReturnType<typeof useMusicPlayer> | undefined
    const MusicView = defineComponent({
        setup() {
            viewPlayer = useMusicPlayer()
            return () => h('div')
        },
    })
    const App = defineComponent({
        setup() {
            player = provideMusicPlayer()
            return () => showMusicView.value ? h(MusicView) : h('main')
        },
    })
    const app = renderer.createApp(App)
    app.mount({ children: [] })
    if (!player || !viewPlayer) throw new Error('Player was not provided')

    player.load([track('first'), track('second')])
    const first = FakeHowl.instances[0]!
    expect(viewPlayer).toBe(player)
    showMusicView.value = false
    await nextTick()
    expect(first.unloaded).toBe(false)
    expect(player.isPlaying.value).toBe(true)

    first.options.onend()
    expect(first.unloaded).toBe(true)
    expect(player.currentTrack()?.id).toBe('second')
    expect(player.isPlaying.value).toBe(true)
    expect(player.playlist.value.map(item => item.id)).toEqual(['first', 'second'])

    player.toggle()
    expect(player.isPlaying.value).toBe(false)
    showMusicView.value = true
    await nextTick()
    expect(viewPlayer).toBe(player)
    expect(player.currentIndex.value).toBe(1)
    const second = FakeHowl.instances[1]!
    player.toggle()
    expect(player.isPlaying.value).toBe(true)
    player.load([track('new')])
    expect(second.unloaded).toBe(true)
    expect(player.currentTrack()?.id).toBe('new')
    app.unmount()
    expect(FakeHowl.instances[2]!.unloaded).toBe(true)
})
