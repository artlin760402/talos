import { Link, Text, wrapAnsi } from '@hermes/ink'
import { Fragment, type ReactNode } from 'react'

import type { Theme } from '../theme.js'

import { bareUrlEnd, FENCE_CLOSE_RE, FENCE_RE, sanitizeTerminalText } from './markdown.js'

type Row = { node: ReactNode; text: string }
type Span = { draw: (text: ReactNode) => ReactNode; text: string }

const INDENTED_CODE_RE = /^(?: {4}| {0,3}\t)/

// The user picks an answer from this text, so only marks that cannot be anything else are dropped.
// `**` must hug a phrase that stands on its own: not a glob (`**/*.log`, `src/**`), a power (`a**2`)
// or keyword arguments (`**kwargs`). Code inside a bold phrase may hold stars of its own.
const MARK_RE = new RegExp(
  [
    '(?<!`)`(?!\\s*`)([^`]+)`(?!`)', // 1    code
    '(?<!!)\\[(?!\\s*\\])([^\\[\\]]+)\\]\\(((?:https?:\\/\\/|mailto:)(?:[^\\s()]|\\([^\\s()]*\\))+)\\)', // 2,3  link
    '(https?:\\/\\/[^\\s<`]+)', // 4    bare URL
    '(?<![\\w*/\\\\.$-])\\*\\*(?![\\s*/.,;:!?)\\]}])((?:`[^`]*`|(?!\\*\\*)[^`])+)(?<![\\s*/(\\[{])\\*\\*(?![\\w*/]|\\.\\w)' // 5    bold
  ].join('|'),
  'g'
)

const spansOf = (source: string, t: Theme, draw: Span['draw'] = text => text): Span[] => {
  const spans: Span[] = []
  let last = 0

  for (const m of source.matchAll(MARK_RE)) {
    const [whole, code, label, href, bare, bold] = m
    const url = href ?? (bare && bareUrlEnd(source.slice(0, m.index), bare))

    spans.push({ draw, text: source.slice(last, m.index) })
    last = m.index + (bare ? url! : whole).length

    if (bold) {
      spans.push(...spansOf(bold, t, text => <Text bold>{text}</Text>))
    } else if (url) {
      spans.push({
        draw: text =>
          draw(
            <Link url={url}>
              <Text color={t.color.accent} underline>
                {text}
              </Text>
            </Link>
          ),
        text: label ?? url
      })
    } else if (code) {
      spans.push({
        draw: text =>
          draw(
            <Text color={t.color.accent} dimColor>
              {text}
            </Text>
          ),
        text: code
      })
    }
  }

  return [...spans, { draw, text: source.slice(last) }]
}

/** One line wrapped to `width`. The drawn text is wrapped, so a bold run or a link stays whole across rows. */
const inlineRows = (line: string, width: number, t: Theme): Row[] => {
  // wrapAnsi composes accents and reads escapes; the offsets below need its text to equal ours.
  const source = sanitizeTerminalText(line.replace(/\t/g, '  ')).normalize()
  let spans = spansOf(source, t)
  let plain = spans.map(span => span.text).join('')

  if (plain !== plain.normalize()) {
    // Dropping a mark put an accent next to a letter: show the line as written.
    spans = [{ draw: text => text, text: source }]
    plain = source
  }

  let from = 0

  return wrapAnsi(plain, width, { hard: true, trim: false })
    .split('\n')
    .map(text => {
      let at = 0

      const node = spans.map((span, k) => {
        const start = at
        at += span.text.length
        const part = span.text.slice(Math.max(0, from - start), Math.max(0, from + text.length - start))

        return part ? <Fragment key={k}>{span.draw(part)}</Fragment> : null
      })

      from += text.length

      return { node, text }
    })
}

/**
 * A clarify question or choice as rows of at most `width`: bold, inline code and links are formatted,
 * everything else shows as the model wrote it, and code blocks are not touched at all.
 */
export function clarifyRows(source: string, width: number, t: Theme): Row[] {
  let fence = ''

  return source.split('\n').flatMap(line => {
    const indented = !fence && INDENTED_CODE_RE.test(line)
    const mark = indented ? undefined : (fence ? FENCE_CLOSE_RE : FENCE_RE).exec(line)?.[1]
    const code = indented || fence || mark

    if (mark?.startsWith(fence)) {
      fence = fence ? '' : mark
    }

    return code
      ? wrapAnsi(line, width, { hard: true, trim: false })
          .split('\n')
          .map(text => ({ node: text, text }))
      : inlineRows(line, width, t)
  })
}
