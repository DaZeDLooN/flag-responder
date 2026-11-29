// Helpers for putting untrusted text into Flag Responder hovers.
//
// Hovers are trusted Markdown so their toggle and kill-switch links work. Flag names,
// descriptions, values, environment names and Feature Health alert text are written by
// other people (alerts arrive through a webhook), so they must never be able to add
// links, command URIs or table cells of their own.

const MARKDOWN_SPECIAL = /[\\`*_{}[\]()#+\-.!|<>~$]/g;

/** Escapes text so it renders literally: no links, emphasis, icons or table breaks. */
export function escapeMarkdown(text: string): string {
  return text.replace(/\r?\n/g, ' ').replace(MARKDOWN_SPECIAL, '\\$&');
}

/**
 * Renders text as inline code. Backticks inside are replaced so the span cannot be closed
 * early; inside a table cell, pipes are escaped so the value stays in its cell.
 */
export function codeSpan(text: string, inTable = false): string {
  let body = text.replace(/\r?\n/g, ' ').replace(/`/g, "'");
  if (inTable) {
    body = body.replace(/\|/g, '\\|');
  }
  return `\`${body}\``;
}

/** Returns a link target that is safe in Markdown, or undefined when the URL is not http(s). */
export function safeHttpUrl(url: string): string | undefined {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return undefined;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return undefined;
  }
  return parsed.href.replace(/\(/g, '%28').replace(/\)/g, '%29');
}
