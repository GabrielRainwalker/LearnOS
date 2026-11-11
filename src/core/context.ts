/**
 * Context filtering for source visibility.
 *
 * Closing the source is the harness's act, not a request to the model. The
 * `context` hook calls this pure function so source blocks leave the model's
 * context exactly when they leave the learner's view
 * (docs/architecture/source-ingestion-and-provenance.md, "Duas vistas").
 */

/** Any message that can carry tool-result details. */
export interface MessageWithDetails {
  details?: unknown;
}

/**
 * Returns the messages the model may see. While `hidden`, every tool result
 * marked `details.learningOsSource === true` is removed; while visible, the
 * list is returned unchanged. Never mutates the input.
 */
export function stripSourceMessages<T extends MessageWithDetails>(messages: T[], hidden: boolean): T[] {
  if (!hidden) return messages;
  return messages.filter((message) => !isSourceMessage(message));
}

function isSourceMessage(message: MessageWithDetails): boolean {
  const details = message.details;
  if (typeof details !== "object" || details === null) return false;
  return (details as { learningOsSource?: unknown }).learningOsSource === true;
}
