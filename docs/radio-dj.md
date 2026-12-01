# Radio DJ
- enhance existing getSiimilarSongs2 function to improve song recommendation accuracy

# Discussions
High-Impact Upgrades for a 4,000-Track Local Library
With ~4,000 tracks in SQLite and local GPU capacity on your workstation, you can get remarkably close to commercial station quality without needing millions of users:
1. Add a "Radio DJ" Sequence Pass (Biggest Immediate Win)
Separate scoring from ordering. After scoring all candidate tracks:
•	Drop the +100 same-artist bonus down to +15 or +20 (and +5 for same album). A similar-song station should surface other artists who sound like the seed, not just play the seed's own album back to you.
•	Enforce a sliding-window cooldown: Iterate through your top ~200 scored candidates and pick the highest-scoring track whose artist hasn't appeared in the last 4 tracks (and whose album hasn't appeared in the last 8 tracks).
•	Apply star ratings as a multiplier, not a flat add: Multiply the similarity score by 0.7 for 1–2 star tracks, 1.0 for unrated/3-star tracks, and 1.2 for 4–5 star tracks so ratings break ties without hijacking relevance.
2. Replace Exact Tag Matching with Dense Embeddings
Instead of counting identical strings (+30 each), generate a compact text profile for every track during your enrichment pass—combining artist, album, year, MusicBrainz genres/styles, and a 2-sentence LLM description of the track's mood, instrumentation, and vocal style—and run it through a local embedding model (such as nomic-embed-text or bge-m3 via Ollama).
•	Store the resulting Float32Array vector as a BLOB in SQLite.
•	With 4,000 tracks, computing exact cosine similarity across your entire library in Bun takes ~1–2 milliseconds in memory—no vector database extension required. Semantic similarity will naturally connect Post-Punk, New Wave, and Indie Rock without manual rules.
3. Extract Basic Acoustic Features Locally
Metadata tells you what a song is; audio analysis tells you how it feels. A quick batch script (using Python's librosa or essentia on your workstation) can scan your audio files once and store four numbers per track in SQLite:
•	BPM (Tempo)
•	RMS Energy / Loudness (quiet vs. intense)
•	Spectral Centroid (dark/warm vs. bright/trebly)
•	Danceability / Onset strength (rhythmic vs. ambient)
Normalizing those four numbers (0.0 to 1.0) and penalizing large Euclidean distance between the seed track and candidates immediately stops a slow acoustic ballad from bleeding into a high-energy rock queue.
4. Expand Co-Occurrence with MusicBrainz Relationships
Since your library is tagged via beets / MusicBrainz, your tracks already carry MusicBrainz Artist IDs (MBIDs). A one-time enrichment script querying the MusicBrainz API (or local mirror) for artist relationships—member of band, collaborated with, producer, and weighted community genre tags—gives you a rich artist-adjacency graph that mimics collaborative filtering for a single-user library.