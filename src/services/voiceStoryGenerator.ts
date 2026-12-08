import type {
    VoiceExtractedEvent,
    VoiceExtractedMetadata,
    VoiceExtractedSubject,
    VoiceMentionedPerson,
    VoiceOllamaModel,
    VoiceSpeakerMap,
    VoiceStoryStyle,
    VoiceTranscriptCorrection,
} from '../types/voice'

export const DEFAULT_OLLAMA_BASE_URL = (
    process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434'
).replace(/\/+$/, '')

export const DEFAULT_VOICE_STORY_MODEL = process.env.VOICE_STORY_MODEL || 'gemma4:12b'

export interface GenealogyPersonCandidate {
    id: string
    displayName: string
    givenName: string | null
    surname: string | null
    maidenName: string | null
    nickname: string | null
    birthYear: number | null
}

export interface GenerateVoiceStoryInput {
    filename: string
    markdown: string
    speakerMap: VoiceSpeakerMap
    genealogyPeople: GenealogyPersonCandidate[]
    model?: string
    style?: VoiceStoryStyle
    instructions?: string
    ollamaBaseUrl?: string
}

export interface GenerateVoiceStoryResult {
    storyMarkdown: string
    metadata: VoiceExtractedMetadata
}

export interface VoiceStoryGenerator {
    listModels(): Promise<{ defaultModel: string; models: VoiceOllamaModel[]; reachable: boolean }>
    generate(input: GenerateVoiceStoryInput): Promise<GenerateVoiceStoryResult>
}

const EXCLUDED_MODEL_PATTERNS = [/embed/i, /bge-/i, /moondream/i]

function normalizeName(value: string | null | undefined): string {
    return (value ?? '')
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim()
}

/**
 * Deterministically match an extracted name against the existing genealogy_people roster.
 */
export function matchGenealogyPerson(
    rawName: string | null | undefined,
    roster: GenealogyPersonCandidate[],
): { id: string; displayName: string } | null {
    const target = normalizeName(rawName)
    if (!target || roster.length === 0) return null

    // 1. Exact displayName match
    for (const p of roster) {
        if (normalizeName(p.displayName) === target) {
            return { id: p.id, displayName: p.displayName }
        }
    }

    // 2. Exact given + surname or given + maidenName match
    for (const p of roster) {
        const full = normalizeName(`${p.givenName ?? ''} ${p.surname ?? ''}`)
        const maiden = normalizeName(`${p.givenName ?? ''} ${p.maidenName ?? ''}`)
        if ((full && full === target) || (maiden && maiden === target)) {
            return { id: p.id, displayName: p.displayName }
        }
    }

    // 3. Unique nickname match (e.g. "Grandad", "Doc")
    const nicknameMatches = roster.filter((p) => {
        const nick = normalizeName(p.nickname)
        return nick.length >= 2 && (nick === target || target.split(' ').includes(nick))
    })
    if (nicknameMatches.length === 1) {
        return { id: nicknameMatches[0]!.id, displayName: nicknameMatches[0]!.displayName }
    }

    // 4. Unique given-name match when target is a single word
    if (!target.includes(' ') && target.length >= 3) {
        const givenMatches = roster.filter((p) => normalizeName(p.givenName) === target)
        if (givenMatches.length === 1) {
            return { id: givenMatches[0]!.id, displayName: givenMatches[0]!.displayName }
        }
    }

    return null
}

/**
 * Strip <think> blocks and markdown fences so JSON parsing succeeds across reasoning & standard models.
 */
export function stripThinkingAndFences(raw: string): string {
    let text = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()
    const fenced = /^```(?:json|markdown|md)?\s*\n([\s\S]*?)\n```\s*$/i.exec(text)
    if (fenced?.[1]) {
        text = fenced[1].trim()
    }
    return text
}

export function extractJsonObject(raw: string): Record<string, unknown> {
    const cleaned = stripThinkingAndFences(raw)
    try {
        const parsed = JSON.parse(cleaned)
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>
        }
    } catch {
        // Fallback: locate outermost JSON object
    }

    const firstBrace = cleaned.indexOf('{')
    const lastBrace = cleaned.lastIndexOf('}')
    if (firstBrace >= 0 && lastBrace > firstBrace) {
        const parsed = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1))
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>
        }
    }

    throw new Error('Model did not return a valid JSON analysis object')
}

function asString(value: unknown): string {
    return typeof value === 'string' ? value.trim() : ''
}

function asOptionalString(value: unknown): string | null {
    const s = asString(value)
    return s.length > 0 ? s : null
}

function asConfidence(value: unknown): 'high' | 'medium' | 'low' {
    if (value === 'high' || value === 'medium' || value === 'low') return value
    return 'medium'
}

function asOptionalYear(value: unknown): number | null {
    if (typeof value === 'number' && Number.isInteger(value) && value >= 1700 && value <= 2100) {
        return value
    }
    if (typeof value === 'string') {
        const match = /\b(1[789]\d{2}|20\d{2})\b/.exec(value)
        if (match?.[1]) return Number.parseInt(match[1], 10)
    }
    return null
}

function buildRosterContext(roster: GenealogyPersonCandidate[]): string {
    if (roster.length === 0) return '(No family members in genealogy tree yet.)'
    return roster
        .slice(0, 200)
        .map((p) => {
            const extras: string[] = []
            if (p.nickname) extras.push(`aka "${p.nickname}"`)
            if (p.maidenName) extras.push(`maiden: ${p.maidenName}`)
            if (p.birthYear) extras.push(`b. ${p.birthYear}`)
            return `- ${p.displayName}${extras.length ? ` (${extras.join(', ')})` : ''}`
        })
        .join('\n')
}

function buildSpeakerContext(speakerMap: VoiceSpeakerMap): string {
    const entries = Object.entries(speakerMap)
    if (entries.length === 0) return '(Speakers not yet manually labeled.)'
    return entries.map(([id, info]) => `- ${id} = ${info.displayName}`).join('\n')
}

function stylePromptInstructions(style: VoiceStoryStyle): string {
    switch (style) {
        case 'oral_history':
            return [
                'Style: Edited Oral History.',
                '- Stay very close to the speaker\'s own first-person voice, rhythm, and phrasing.',
                '- Clean up filler words, false starts, and interviewer backchannels ("yeah", "uh-huh", "wow"), and organize into clear paragraphs with short section headings if the topic shifts.',
                '- Use blockquotes or natural narrative flow while preserving the authenticity of spoken storytelling.',
            ].join('\n')
        case 'biography':
            return [
                'Style: Concise Biography.',
                '- Write in clear, polished third-person biographical prose.',
                '- Group related memories under descriptive `##` section headings with approximate dates and locations when mentioned.',
                '- Include 1–3 short direct quotes from the speaker where they add personality.',
            ].join('\n')
        case 'memoir':
        default:
            return [
                'Style: Warm Family Memoir.',
                '- Craft a vivid, engaging, and cohesive family story written for future generations to read and enjoy.',
                '- Preserve the storyteller\'s humor, personality, and memorable turns of phrase through well-placed direct quotes.',
                '- Trim interviewer backchannels ("no", "wow", "uh-huh") and smooth out spoken repetition into natural, flowing narrative prose with `##` headings if there are multiple distinct anecdotes.',
            ].join('\n')
    }
}

async function callOllamaChat(
    baseUrl: string,
    model: string,
    messages: Array<{ role: 'system' | 'user'; content: string }>,
    options: { temperature: number; format?: 'json'; numCtx?: number },
): Promise<string> {
    const totalChars = messages.reduce((sum, m) => sum + m.content.length, 0)
    const dynamicCtx = Math.min(
        32768,
        Math.max(8192, Math.ceil(totalChars / 3) + 6144),
    )

    const res = await fetch(`${baseUrl}/api/chat`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            model,
            messages,
            stream: false,
            think: false,
            ...(options.format ? { format: options.format } : {}),
            options: {
                temperature: options.temperature,
                num_ctx: options.numCtx ?? dynamicCtx,
            },
        }),
    })

    if (!res.ok) {
        const errText = await res.text().catch(() => '')
        throw new Error(`Ollama request failed (${res.status}): ${errText || res.statusText}`)
    }

    const data = (await res.json()) as {
        message?: { content?: string; thinking?: string }
        response?: string
        done_reason?: string
    }
    const content = data.message?.content ?? data.response ?? ''
    if (!content.trim()) {
        const reason = data.done_reason ? ` (done_reason: ${data.done_reason})` : ''
        throw new Error(`Ollama model "${model}" returned an empty response${reason}`)
    }
    return content
}

export function createVoiceStoryGenerator(
    defaultOllamaBaseUrl: string = DEFAULT_OLLAMA_BASE_URL,
): VoiceStoryGenerator {
    const baseUrl = defaultOllamaBaseUrl.replace(/\/+$/, '')

    return {
        async listModels() {
            try {
                const res = await fetch(`${baseUrl}/api/tags`, {
                    signal: AbortSignal.timeout(4000),
                })
                if (!res.ok) {
                    return {
                        defaultModel: DEFAULT_VOICE_STORY_MODEL,
                        models: [],
                        reachable: false,
                    }
                }
                const data = (await res.json()) as {
                    models?: Array<{
                        name?: string
                        size?: number
                        details?: { parameter_size?: string; context_length?: number }
                    }>
                }
                const models: VoiceOllamaModel[] = (data.models ?? [])
                    .filter(
                        (m): m is Required<Pick<typeof m, 'name'>> & typeof m =>
                            typeof m.name === 'string' &&
                            !EXCLUDED_MODEL_PATTERNS.some((re) => re.test(m.name!)),
                    )
                    .map((m) => ({
                        name: m.name,
                        sizeBytes: typeof m.size === 'number' ? m.size : 0,
                        parameterSize: m.details?.parameter_size ?? null,
                        contextLength: m.details?.context_length ?? null,
                    }))
                    .sort((a, b) => {
                        if (a.name === DEFAULT_VOICE_STORY_MODEL) return -1
                        if (b.name === DEFAULT_VOICE_STORY_MODEL) return 1
                        return a.name.localeCompare(b.name)
                    })

                const preferred = models.some((m) => m.name === DEFAULT_VOICE_STORY_MODEL)
                    ? DEFAULT_VOICE_STORY_MODEL
                    : (models[0]?.name ?? DEFAULT_VOICE_STORY_MODEL)

                return {
                    defaultModel: preferred,
                    models,
                    reachable: true,
                }
            } catch {
                return {
                    defaultModel: DEFAULT_VOICE_STORY_MODEL,
                    models: [],
                    reachable: false,
                }
            }
        },

        async generate(input: GenerateVoiceStoryInput): Promise<GenerateVoiceStoryResult> {
            const targetBaseUrl = (input.ollamaBaseUrl || baseUrl).replace(/\/+$/, '')
            const model = input.model?.trim() || DEFAULT_VOICE_STORY_MODEL
            const style: VoiceStoryStyle = input.style ?? 'memoir'
            const rosterText = buildRosterContext(input.genealogyPeople)
            const speakerText = buildSpeakerContext(input.speakerMap)
            const extraInstructions = input.instructions?.trim() || ''

            // Pass 1: Strictly grounded structured extraction
            const pass1System = [
                'You are an expert family historian and oral-history archivist.',
                'Analyze the provided interview transcript and extract structured facts strictly grounded in what was actually said.',
                'NEVER invent names, dates, locations, or events not supported by the transcript.',
                'When a spoken word looks like a speech-to-text mishearing (e.g., "box holes" for "foxholes", "NACU missile" for "Nike missile"), list it in possibleTranscriptCorrections.',
                'Return ONLY a valid JSON object matching this exact schema:',
                '{',
                '  "title": "Compelling, specific story title",',
                '  "summary": "2-3 sentence summary of what the story is about",',
                '  "primarySubject": { "name": "Person the story is primarily about", "confidence": "high|medium|low", "reason": "Why this person is the main subject" },',
                '  "mentionedPeople": [{ "name": "Full or partial name", "role": "storyteller|subject|relative|friend|other" }],',
                '  "timePeriod": { "eventDate": "YYYY-MM-DD or YYYY-MM or YYYY or null", "eventYear": 1958, "label": "e.g. Late 1950s or null" },',
                '  "locations": ["City, State or place name"],',
                '  "keyEvents": [{ "title": "Short event title", "approximateDate": "string or null", "location": "string or null", "summary": "1-2 sentence grounded summary" }],',
                '  "notableQuotes": ["Memorable verbatim quote from the transcript"],',
                '  "possibleTranscriptCorrections": [{ "heard": "exact text in transcript", "suggested": "likely intended word/phrase", "context": "brief explanation" }]',
                '}',
            ].join('\n')

            const pass1User = [
                `Recording filename: ${input.filename}`,
                '',
                'Known speakers:',
                speakerText,
                '',
                'Existing family members in genealogy tree (use to recognize exact spellings of family names):',
                rosterText,
                extraInstructions ? `\nUser focus note:\n${extraInstructions}` : '',
                '',
                'Transcript Markdown:',
                input.markdown,
            ]
                .filter(Boolean)
                .join('\n')

            const rawAnalysis = await callOllamaChat(
                targetBaseUrl,
                model,
                [
                    { role: 'system', content: pass1System },
                    { role: 'user', content: pass1User },
                ],
                { temperature: 0.15, format: 'json' },
            )

            const parsed = extractJsonObject(rawAnalysis)

            const rawSubject =
                parsed.primarySubject && typeof parsed.primarySubject === 'object'
                    ? (parsed.primarySubject as Record<string, unknown>)
                    : null
            const subjectName = rawSubject ? asString(rawSubject.name) : ''
            const matchedSubject = subjectName
                ? matchGenealogyPerson(subjectName, input.genealogyPeople)
                : null

            const primarySubject: VoiceExtractedSubject | null = subjectName
                ? {
                      name: subjectName,
                      matchedPersonId: matchedSubject?.id ?? null,
                      matchedPersonName: matchedSubject?.displayName ?? null,
                      confidence: asConfidence(rawSubject?.confidence),
                      reason: asString(rawSubject?.reason),
                  }
                : null

            const mentionedPeople: VoiceMentionedPerson[] = Array.isArray(parsed.mentionedPeople)
                ? parsed.mentionedPeople
                      .map((entry): VoiceMentionedPerson | null => {
                          if (!entry || typeof entry !== 'object') return null
                          const rec = entry as Record<string, unknown>
                          const name = asString(rec.name)
                          if (!name) return null
                          const matched = matchGenealogyPerson(name, input.genealogyPeople)
                          return {
                              name,
                              role: asString(rec.role) || 'mentioned',
                              matchedPersonId: matched?.id ?? null,
                              matchedPersonName: matched?.displayName ?? null,
                          }
                      })
                      .filter((x): x is VoiceMentionedPerson => x !== null)
                : []

            const rawTime =
                parsed.timePeriod && typeof parsed.timePeriod === 'object'
                    ? (parsed.timePeriod as Record<string, unknown>)
                    : {}

            const keyEvents: VoiceExtractedEvent[] = Array.isArray(parsed.keyEvents)
                ? parsed.keyEvents
                      .map((entry): VoiceExtractedEvent | null => {
                          if (!entry || typeof entry !== 'object') return null
                          const rec = entry as Record<string, unknown>
                          const title = asString(rec.title)
                          const summary = asString(rec.summary)
                          if (!title && !summary) return null
                          return {
                              title: title || 'Memory',
                              approximateDate: asOptionalString(rec.approximateDate),
                              location: asOptionalString(rec.location),
                              summary,
                          }
                      })
                      .filter((x): x is VoiceExtractedEvent => x !== null)
                : []

            const possibleTranscriptCorrections: VoiceTranscriptCorrection[] = Array.isArray(
                parsed.possibleTranscriptCorrections,
            )
                ? parsed.possibleTranscriptCorrections
                      .map((entry): VoiceTranscriptCorrection | null => {
                          if (!entry || typeof entry !== 'object') return null
                          const rec = entry as Record<string, unknown>
                          const heard = asString(rec.heard)
                          const suggested = asString(rec.suggested)
                          if (!heard || !suggested || heard.toLowerCase() === suggested.toLowerCase()) {
                              return null
                          }
                          return {
                              heard,
                              suggested,
                              context: asString(rec.context),
                          }
                      })
                      .filter((x): x is VoiceTranscriptCorrection => x !== null)
                : []

            const defaultTitle = input.filename.replace(/\.[^.]+$/, '')
            const metadata: VoiceExtractedMetadata = {
                title: asString(parsed.title) || defaultTitle,
                summary: asString(parsed.summary),
                primarySubject,
                mentionedPeople,
                timePeriod: {
                    eventDate: asOptionalString(rawTime.eventDate),
                    eventYear:
                        asOptionalYear(rawTime.eventYear) ??
                        asOptionalYear(rawTime.eventDate) ??
                        asOptionalYear(rawTime.label),
                    label: asOptionalString(rawTime.label),
                },
                locations: Array.isArray(parsed.locations)
                    ? Array.from(
                          new Set(
                              parsed.locations
                                  .map((loc) => asString(loc))
                                  .filter((loc) => loc.length > 0),
                          ),
                      )
                    : [],
                keyEvents,
                notableQuotes: Array.isArray(parsed.notableQuotes)
                    ? parsed.notableQuotes.map((q) => asString(q)).filter(Boolean)
                    : [],
                possibleTranscriptCorrections,
                model,
                style,
                generatedAt: new Date().toISOString(),
            }

            // Pass 2: Coherent, engaging story generation
            const pass2System = [
                'You are a gifted family biographer turning a spoken family interview into a coherent, engaging Markdown story for a genealogy archive.',
                stylePromptInstructions(style),
                '',
                'Strict rules:',
                '- Stay 100% faithful to the facts, names, places, and events in the transcript. NEVER invent details, dialogue, or dates.',
                '- Start with a single `# <Title>` heading.',
                '- Gently smooth obvious speech-to-text slips only when clear from context; if a detail is unclear, keep it understated rather than guessing.',
                '- Output clean Markdown only (no preamble like "Here is your story:").',
            ].join('\n')

            const pass2User = [
                `Suggested title: ${metadata.title}`,
                metadata.primarySubject
                    ? `Primary subject: ${metadata.primarySubject.matchedPersonName || metadata.primarySubject.name}`
                    : '',
                metadata.timePeriod.label || metadata.timePeriod.eventDate
                    ? `Time period: ${metadata.timePeriod.label || metadata.timePeriod.eventDate}`
                    : '',
                metadata.locations.length > 0 ? `Locations: ${metadata.locations.join(', ')}` : '',
                metadata.keyEvents.length > 0
                    ? `Key events:\n${metadata.keyEvents.map((e) => `- ${e.title}: ${e.summary}`).join('\n')}`
                    : '',
                metadata.possibleTranscriptCorrections.length > 0
                    ? `Likely transcription slips to be mindful of:\n${metadata.possibleTranscriptCorrections.map((c) => `- "${c.heard}" -> "${c.suggested}"`).join('\n')}`
                    : '',
                extraInstructions ? `Additional user guidance: ${extraInstructions}` : '',
                '',
                'Source Transcript Markdown:',
                input.markdown,
            ]
                .filter(Boolean)
                .join('\n\n')

            const rawStory = await callOllamaChat(
                targetBaseUrl,
                model,
                [
                    { role: 'system', content: pass2System },
                    { role: 'user', content: pass2User },
                ],
                { temperature: 0.45 },
            )

            const storyMarkdown = `${stripThinkingAndFences(rawStory).trim()}\n`

            return {
                storyMarkdown,
                metadata,
            }
        },
    }
}
