import { describe, expect, test } from 'bun:test'
import {
    decodeAppleMusicExport,
    extractMusicPathTail,
    matchAppleMusicTracks,
    parseAppleMusicPlaylist,
    playlistNameFromPath,
    type LibraryAudioFile,
} from './appleMusicPlaylist'

function encodeUtf16Le(text: string, withBom = false): Uint8Array {
    const out = new Uint8Array((withBom ? 2 : 0) + text.length * 2)
    let offset = 0
    if (withBom) {
        out[0] = 0xff
        out[1] = 0xfe
        offset = 2
    }
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i)
        out[offset + i * 2] = code & 0xff
        out[offset + i * 2 + 1] = code >> 8
    }
    return out
}

describe('appleMusicPlaylist', () => {
    test('decodes UTF-16LE with and without BOM and UTF-8', () => {
        const sample = 'Name\tArtist\tLocation\rPangea\tProfessor Kliq\tMacintosh HD/Users/test/Music/iTunes/iTunes Media/Music/Professor Kliq/Album/12 Pangea.mp3'
        expect(decodeAppleMusicExport(encodeUtf16Le(sample, true))).toBe(sample)
        expect(decodeAppleMusicExport(encodeUtf16Le(sample, false))).toBe(sample)
        expect(decodeAppleMusicExport(new TextEncoder().encode(sample))).toBe(sample)
    })

    test('parses CR-delimited TSV with quoted fields and derives playlist name', () => {
        const raw = [
            'Name\tArtist\tAlbum\tSize\tTime\tTrack Number\tLocation',
            '"Mambo [Radio Mix]"\tAzucar Moreno\tMambo (Remix)\t8214212\t232\t1\tMacintosh HD/Users/dougpark/Music/iTunes/iTunes Media/Music/Azucar Moreno/Mambo (Remix)/01 Mambo.m4a',
        ].join('\r')

        const tracks = parseAppleMusicPlaylist(raw)
        expect(tracks).toHaveLength(1)
        expect(tracks[0]).toMatchObject({
            rowNumber: 2,
            name: 'Mambo [Radio Mix]',
            artist: 'Azucar Moreno',
            album: 'Mambo (Remix)',
            sizeBytes: 8214212,
            durationSec: 232,
            trackNumber: 1,
        })
        expect(playlistNameFromPath('/tmp/playlists/A_playlist.txt')).toBe('A_playlist')
    })

    test('extracts music path tail for slash and HFS colon locations', () => {
        expect(
            extractMusicPathTail('Macintosh HD/Users/doug/Music/iTunes/iTunes Media/Music/Artist/Album/01 Song.m4a')
        ).toBe('Artist/Album/01 Song.m4a')
        expect(
            extractMusicPathTail('Macintosh HD:Users:doug:Music:iTunes:iTunes Media:Music:Artist:Album:01 Song.m4a')
        ).toBe('Artist/Album/01 Song.m4a')
    })

    test('matches by path tail, filename, title+artist, collapses duplicates, and reports unmatched', () => {
        const library: LibraryAudioFile[] = [
            {
                id: 'f1',
                path: '/media/Music/Professor Kliq/Album/12 Pangea.mp3',
                filename: '12 Pangea.mp3',
                audioTitle: 'Pangea',
                audioArtist: 'Professor Kliq',
                audioAlbumArtist: null,
                audioAlbum: 'Album',
                audioTrackNumber: 12,
                audioDurationSec: 268.2,
                sizeBytes: 8720090,
            },
            {
                id: 'f2',
                path: '/media/Music/Renamed/01 Ghostbusters.m4a',
                filename: '01 Ghostbusters.m4a',
                audioTitle: 'Ghostbusters',
                audioArtist: 'Ray Parker, Jr.',
                audioAlbumArtist: null,
                audioAlbum: 'Ghostbusters',
                audioTrackNumber: 1,
                audioDurationSec: 240.1,
                sizeBytes: 9226713,
            },
            {
                id: 'f3',
                path: '/media/Music/Other/science.flac',
                filename: 'science.flac',
                audioTitle: 'She Blinded Me With Science',
                audioArtist: 'Thomas Dolby',
                audioAlbumArtist: null,
                audioAlbum: 'Golden Age',
                audioTrackNumber: 3,
                audioDurationSec: 310,
                sizeBytes: 25000000,
            },
        ]

        const raw = [
            'Name\tArtist\tAlbum\tSize\tTime\tLocation',
            'Pangea\tProfessor Kliq\tAlbum\t8720090\t268\tMacintosh HD/Users/x/Music/iTunes/iTunes Media/Music/Professor Kliq/Album/12 Pangea.mp3',
            'Pangea\tProfessor Kliq\tAlbum\t8720090\t268\tMacintosh HD/Users/x/Music/iTunes/iTunes Media/Music/Professor Kliq/Album/12 Pangea.mp3',
            'Ghostbusters\tRay Parker, Jr.\tGhostbusters\t9226713\t240\tMacintosh HD/Users/x/Music/iTunes/iTunes Media/Music/Ray Parker/Ghostbusters/01 Ghostbusters.m4a',
            'She Blinded Me With Science\tThomas Dolby\tDifferent Album\t1000\t310\t',
            'Missing Song\tUnknown Artist\tNo Album\t1234\t180\t',
        ].join('\r')

        const result = matchAppleMusicTracks(parseAppleMusicPlaylist(raw), library)
        expect(result.matched.map((m) => [m.file.id, m.strategy])).toEqual([
            ['f1', 'path_tail'],
            ['f2', 'filename_size'],
            ['f3', 'title_artist'],
        ])
        expect(result.duplicates).toHaveLength(1)
        expect(result.duplicates[0]?.file.id).toBe('f1')
        expect(result.unmatched).toHaveLength(1)
        expect(result.unmatched[0]?.name).toBe('Missing Song')
    })
})
