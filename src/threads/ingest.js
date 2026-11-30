/**
 * Transcript → journal ingester: SEAM ONLY (lane D stub; lane H owns the real one).
 *
 * The dispatcher backfills journals for closed threads that have none, from
 * the transcript archive (`~/.babysit/transcripts`, see
 * src/sessions/transcript_archive.js). Lane H replaces this file; the
 * dispatcher depends on this signature only:
 *
 *   ingest_thread( {
 *       thread_id,     // string: stable thread id (first babysit_id of the chain)
 *       sessions,      // Object[]: every stored launch record of the thread, oldest first
 *       archive_root,  // string: transcript archive root (exists when called)
 *   } ) => Promise<{ appended: number }>
 *
 * It must be idempotent (cursors + source_id dedupe in src/threads/journal.js),
 * may take a while, and should throw only on unexpected failure.
 */

/**
 * @param {Object} options - `{ thread_id, sessions, archive_root }`
 * @returns {Promise<{ appended: number }>}
 */
export const ingest_thread = async () => ( { appended: 0 } )

// Lets the dispatcher skip backfill bookkeeping until the real ingester lands
export const INGEST_STUB = true
