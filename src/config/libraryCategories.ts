import {
    Archive,
    Book,
    BookOpen,
    Camera,
    Clapperboard,
    Code2,
    Cpu,
    File,
    FileText,
    Film,
    Folder,
    Gamepad2,
    HardDrive,
    Headphones,
    Image as ImageIcon,
    Layers,
    Music,
    Package,
    Tv,
    Video,
} from 'lucide-vue-next'
import type { FunctionalComponent } from 'vue'

export type MediaCategory = 'image' | 'video' | 'audio' | 'pdf' | 'epub' | 'document' | 'other'

export interface CategoryIconOption {
    key: string
    label: string
    icon: FunctionalComponent
}

export const CATEGORY_ICON_OPTIONS: CategoryIconOption[] = [
    { key: 'folder', label: 'Folder', icon: Folder },
    { key: 'image', label: 'Photos', icon: ImageIcon },
    { key: 'camera', label: 'Camera', icon: Camera },
    { key: 'film', label: 'Film', icon: Film },
    { key: 'video', label: 'Video', icon: Video },
    { key: 'clapperboard', label: 'Movies', icon: Clapperboard },
    { key: 'tv', label: 'TV Shows', icon: Tv },
    { key: 'book', label: 'Books', icon: Book },
    { key: 'book-open', label: 'Reading', icon: BookOpen },
    { key: 'file-text', label: 'Documents', icon: FileText },
    { key: 'music', label: 'Music', icon: Music },
    { key: 'headphones', label: 'Audio', icon: Headphones },
    { key: 'gamepad-2', label: 'Games', icon: Gamepad2 },
    { key: 'cpu', label: 'Software', icon: Cpu },
    { key: 'code-2', label: 'Code', icon: Code2 },
    { key: 'archive', label: 'Archive', icon: Archive },
    { key: 'package', label: 'Packages', icon: Package },
    { key: 'layers', label: 'Collection', icon: Layers },
]

const ICON_MAP = new Map<string, FunctionalComponent>(
    CATEGORY_ICON_OPTIONS.map((option) => [option.key, option.icon]),
)

export function resolveCategoryIcon(iconKey: string | null | undefined): FunctionalComponent {
    if (!iconKey) return Folder
    return ICON_MAP.get(iconKey) ?? Folder
}

/** Media-type filter chips shown on the unfiltered Files view. */
export const MEDIA_FILTERS: { id: MediaCategory | 'all' | 'uncategorized'; label: string; icon: FunctionalComponent }[] = [
    { id: 'all', label: 'All Files', icon: HardDrive },
    { id: 'uncategorized', label: 'Uncategorized', icon: Folder },
    { id: 'image', label: 'Images', icon: ImageIcon },
    { id: 'video', label: 'Videos', icon: Film },
    { id: 'audio', label: 'Audio', icon: Music },
    { id: 'pdf', label: 'PDFs', icon: BookOpen },
    { id: 'epub', label: 'eBooks', icon: Book },
    { id: 'document', label: 'Documents', icon: FileText },
]

export function getCategoryIcon(mediaCategory: string | null | undefined): FunctionalComponent {
    switch (mediaCategory) {
        case 'image': return ImageIcon
        case 'video': return Film
        case 'audio': return Music
        case 'pdf': return BookOpen
        case 'epub': return Book
        case 'document': return FileText
        default: return File
    }
}
