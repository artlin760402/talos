import { SLASH_COMMAND_RE } from '@hermes/shared'

/** Matches `agent/title_generator.py`'s MAX_DERIVED_TITLE_CHARS, so a draft
 *  doesn't visibly reflow the moment the backend's derived title replaces it. */
const MAX_DRAFT_TITLE_CHARS = 48
/** The backend's MAX_TITLE_INPUT_CHARS: a long paste is never scanned past it. */
const MAX_TITLE_INPUT_CHARS = 1000

// Mirrors `agent/title_generator.py`'s fence + inline-Markdown rules so the
// draft label and the backend's derived title agree on the same text.
// Python's `\w` covers every script and JavaScript's only ASCII, hence `[\p{L}\p{N}_]`.
const FENCE_LINE_RE = /^\s*(`{3,}|~{3,})\s*([\p{L}\p{N}_+.-]*)\s*$/u
// Emphasis stays as typed: `2**8`, `src/**/*.ts` and `__init__` use the same characters.
const MD_CODE_RE = /(?<!`)(`+)(?!`)(.+?)(?<!`)\1(?!`)/g
// `word[key](arg)` and `vec![a](b)` are code; a link or an image never touches the word before it.
const MD_IMAGE_RE = /(?<![\p{L}\p{N}_])!\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/gu
const MD_LINK_RE =
  /(?<![\p{L}\p{N}_!])\[([^[\]]*[^[\]\s][^[\]]*)\]\(\s*(?:mailto:|[^\s()]*\/)(?:[^()]|\([^()]*\))*\)/gu
const MD_LINE_PREFIX_RE = /^(?:#{1,6}\s+|>\s+|(?:[-*+]|\p{Nd}{1,3}[.)])\s+(?:\[[ xX]\]\s+)?)+/u
// Stands in for a code span while the other rules run; a noncharacter, so no real text holds it.
const CODE_MARK = '\uffff'

const collapse = (text: string): string => text.split(/\s+/).filter(Boolean).join(' ')

/**
 * Plain text of one Markdown line: image → its alt text, link to a URL or
 * path → its label, leading heading/quote/list markers dropped. A code span
 * loses its backticks and is otherwise literal. The client-side twin of the
 * backend's `strip_inline_markdown`.
 */
export function stripInlineMarkdown(line: string): string {
  const spans: string[] = []

  const text = line
    .replaceAll(CODE_MARK, '')
    .replace(MD_CODE_RE, (match, _ticks, code: string) =>
      // "` `" would vanish
      code.trim() ? `${CODE_MARK}${spans.push(code) - 1}${CODE_MARK}` : match
    )
    .replace(MD_LINE_PREFIX_RE, '')
    .replace(MD_IMAGE_RE, '$1')
    .replace(MD_LINK_RE, '$1')
    .replace(/\uffff([0-9]+)\uffff/g, (_match, index: string) => spans[Number(index)])

  return collapse(text)
}

/**
 * Name a draft after what the user has typed into it.
 *
 * The client-side twin of the backend's `derive_title`: first line carrying
 * real prose (never a code-fence delimiter or a line that is only markup),
 * Markdown syntax removed, whitespace collapsed, cut on a word boundary. It
 * runs before any session exists, so it can't reach the real titler — a draft
 * has no persisted row and no opening message yet, which is exactly what
 * `apply_instant_title` needs.
 *
 * Empty when there's nothing worth naming, so the caller keeps "New session"
 * rather than showing a title that says less than the placeholder.
 */
export function deriveDraftTitle(text: string): string {
  const lines = text.trim().slice(0, MAX_TITLE_INPUT_CHARS).split('\n')
  let body = ''
  let fence = ''

  for (const candidate of lines) {
    const delimiter = FENCE_LINE_RE.exec(candidate)

    if (delimiter) {
      const [, run, info] = delimiter

      if (!fence) {
        fence = run
      } else if (run.startsWith(fence) && !info) {
        fence = ''
      }

      continue
    }

    // The trailing space stays: `- ` is only a marker and is skipped, `-` is text.
    const line = candidate.trimStart()

    // A line inside an open fence is code and stays as typed.
    if (fence) {
      body = collapse(line)
    } else if (SLASH_COMMAND_RE.test(line)) {
      // A bare `/skin` names the draft after the command rather than the work, the
      // failure the backend titler summarizes away. Title from the argument instead;
      // with no argument there is no intent yet, so the placeholder stands.
      const argument = line.replace(/^\/\S+\s*/, '')
      body = stripInlineMarkdown(argument) || collapse(argument)

      break
    } else {
      body = stripInlineMarkdown(line)
    }

    if (body) {
      break
    }
  }

  // Nothing but markup: the first line stands.
  if (!body && !SLASH_COMMAND_RE.test(lines[0])) {
    body = collapse(lines[0])
  }

  if (!body) {
    return ''
  }

  // Whole characters, as Python counts them: an emoji is one, and is never cut in half.
  const chars = Array.from(body)

  if (chars.length <= MAX_DRAFT_TITLE_CHARS) {
    return body
  }

  // Cut on a word boundary, unless that would throw away more than half of it.
  const cut = chars.slice(0, MAX_DRAFT_TITLE_CHARS)
  const space = cut.lastIndexOf(' ')
  const kept = (space > MAX_DRAFT_TITLE_CHARS / 2 ? cut.slice(0, space) : cut).join('')

  return `${kept.replace(/[\s,.;:—-]+$/, '')}…`
}
