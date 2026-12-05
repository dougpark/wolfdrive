
# 7.1 Song Lyrics


# 7.2 Liner Notes API Guide

The MusicBrainz API Payload (What to Pull)
MusicBrainz splits credits across three distinct entity levels. If you only query the recording, you miss album-level producers and songwriters. You can pull almost everything in two calls per album/track using the inc= parameter:
•	Track-Level Credits (/ws/2/recording/{mbid}?inc=artist-rels+work-rels+work-level-rels+place-rels+recording-rels&fmt=json):
•	artist-rels: Session musicians (with specific instruments in the attributes array, e.g., "Fender Rhodes", "backing vocals"), recording/mixing/mastering engineers, and track producers.
•	work-rels + work-level-rels: Jumps from the specific audio recording to the underlying composition (Work) to pull composers, lyricists, and arrangers, plus original composition dates.
•	place-rels: Recording studios and live venues (e.g., "Recorded at Sunset Sound, Los Angeles"), including exact session date ranges (begin/end) when documented.
•	recording-rels: Sample lineages ("samples", "sampled by"), remixes, and medleys.
•	Album-Level Context (/ws/2/release-group/{mbid}?inc=url-rels+annotation+artist-credits&fmt=json):
•	url-rels: Returns the Wikidata URL (and sometimes direct Wikipedia/Discogs links). From the Wikidata entity ID (Q...), you can fetch the English Wikipedia lead summary via the MediaWiki REST API (/api/rest_v1/page/summary/{title}) to give each album a real editorial liner-note essay.
•	annotation: Free-text liner-note transcriptions, pressing notes, and historical trivia entered by MusicBrainz editors.

# Database ideas
SQLite Schema & Ingestion Strategy
For ~4,200 tracks across roughly 350–450 albums, fetching at 1 req/sec takes around 70 minutes total as a background Bun worker—and zero external calls ever again during playback:
•	Store raw JSON + normalized credits: Cache the raw MusicBrainz JSON blobs in a track_credits_raw table (so you can re-parse new fields later without re-fetching) alongside a normalized track_credits table (track_id, person_name, person_mbid, role_category, role_detail, attributes_json).
•	Album-level table (album_notes): Store the Wikipedia summary, MusicBrainz annotation, recording studios, and release-level producers keyed by release_group_mbid.
•	Local Ollama (gemma4:12b) synthesis (optional): When an album or track has messy annotation text or dense raw credits, you can pass the structured credits + Wikipedia intro to gemma4:12b once during enrichment to generate a clean, readable 2-paragraph "Studio & Song Notes" summary stored right alongside the structured credits.

# UI Ideas
Since you have full desktop width (unlike mobile apps that bury credits behind three taps), you can make liner notes a first-class feature in your player:
•	Persistent "Sleeve" Side Panel: A collapsible right-hand drawer in the music view that updates live as tracks change, grouped cleanly into Songwriting, Performance (Musicians & Instruments), Production & Engineering, and Studio & Session Dates.
•	Clickable Cross-Library Links: Because every contributor has a person_mbid (or normalized name), clicking "Jeff Porcaro" or "Bob Ludwig" in the liner notes can immediately filter your 4,000-track SQLite library to show every other track in your collection they played on or mastered—turning your personal CD collection into a browsable session-player graph.
•	Sample & Cover Lineage Badges: A subtle pill on tracks that have recording-rels or multiple Work recordings in your library (e.g., "Also in your library: 2 other versions").