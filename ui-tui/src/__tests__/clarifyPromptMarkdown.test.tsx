import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'

import { renderSync } from '@hermes/ink'
import React from 'react'
import stripAnsi from 'strip-ansi'
import { expect, it } from 'vitest'

import { ClarifyPrompt } from '../components/prompts.js'
import { DEFAULT_THEME } from '../theme.js'

// Minimal raw-mode TTY stdin: the prompt's useInput needs setRawMode to mount.
class FakeInput extends EventEmitter {
  isRaw = false
  isTTY = true
  readableLength = 0
  read = () => null
  ref = () => {}
  setEncoding = () => {}
  setRawMode = (enabled: boolean) => {
    this.isRaw = enabled
  }
  unref = () => {}
}

const raw = (node: React.ReactElement) => {
  const stdout = Object.assign(new PassThrough(), { columns: 100, isTTY: false, rows: 30 })
  const frames: string[] = []
  stdout.on('data', chunk => frames.push(chunk.toString()))

  const view = renderSync(node, {
    patchConsole: false,
    stdin: new FakeInput() as unknown as NodeJS.ReadStream,
    stdout: stdout as unknown as NodeJS.WriteStream
  })

  view.unmount()
  view.cleanup()

  return frames.join('')
}

const paint = (node: React.ReactElement) => stripAnsi(raw(node))

it('renders clarify questions and choices as Markdown, not literal markers', () => {
  const req = {
    questions: [
      {
        choices: ['**Rebase** onto `main`', 'Merge'],
        qid: 'q1',
        question: 'Which **branch strategy**\nfor `feature/x`?'
      }
    ],
    requestId: 'r1'
  }

  const out = paint(
    <ClarifyPrompt onCancel={() => {}} onQuestionAnswer={() => {}} req={req as never} t={DEFAULT_THEME} />
  )

  expect(out).toContain('Which branch strategy')
  expect(out).toContain('for feature/x?')
  expect(out).toContain('1. Rebase onto main')
  expect(out).not.toContain('**')
  expect(out).not.toContain('`')
})

it('keeps bold and links whole when the question wraps', () => {
  const words = 'alpha bravo charlie delta echo foxtrot golf hotel india juliett kilo lima'
  const url = 'https://docs.example.dev/' + 'deep/'.repeat(8) + 'page'
  const question = `**${words} ${words}** see ${url}, then [the long guide to ${words}](https://guide.example.dev/x)`

  const out = raw(
    <ClarifyPrompt
      cols={60}
      onCancel={() => {}}
      onQuestionAnswer={() => {}}
      req={{ questions: [{ choices: ['a', 'b'], qid: 'q1', question }], requestId: 'r1' } as never}
      t={DEFAULT_THEME}
    />
  )

  const text = stripAnsi(out)
  expect(text).not.toContain('**')
  expect(text).not.toContain('](')
  expect(text.replace(/\s+/g, '')).toContain(`${words}${words}see${url},thenthelongguideto${words}`.replace(/\s+/g, ''))
  // Every piece of a wrapped link opens the whole address (OSC 8 is ESC ] 8 ; params ; url BEL).
  // eslint-disable-next-line no-control-regex -- the assertion is about raw escape bytes
  const targets = new Set([...out.matchAll(/\u001b\]8;[^;]*;([^\u0007]+)\u0007/g)].map(m => m[1]))
  expect(targets).toEqual(new Set([url, 'https://guide.example.dev/x']))
})

// [what the model wrote, what the user must read]; one string when nothing may change.
it.each<[string, string?]>([
  ['Delete *.log and *.tmp'],
  ['Ignore src/*/*.ts and *this* too'],
  ['Delete **/*.log and **/*.tmp'],
  ['Keep src/** and lib/**, or **.log and dist/**'],
  ['Use $VAR/$OTHER or \\(x\\) or $\\hat{a}$ + $\\tilde{n}$ end'],
  ['Install flask==3.0.0 requests==2.32.0'],
  ['Square a**2 b**2, 2 ** 3 ** 4, f(**kwargs) and g(**opts)'],
  ['See [^1] and [^2], x^2^ y^2^, H~2~O, ~~old~~, __init__ and _it_'],
  ['Deploy?<br>Pick one'],
  ['<br>Which region?'],
  ['Read arr[i](x) or ![img](https://e.dev/i.png), `` a`b ``'],
  [
    '```bash **x**\nrm *.log *.tmp **now** `x`\n```\nthen **go**',
    '```bash **x**\nrm *.log *.tmp **now** `x`\n```\nthen go'
  ],
  ['~~~~\n~~~\n**a**\n~~~~\nand **b**', '~~~~\n~~~\n**a**\n~~~~\nand b'],
  ['    rm **a** `b`\n    ```\nthen **go**', '    rm **a** `b`\n    ```\nthen go'],
  ['Run **`rm **/*.log` now** or `a**b` in **src/lib**.', 'Run rm **/*.log now or a**b in src/lib.'],
  [
    '**Rebase:** *.ts with [the guide](https://e.dev/a_(b)), or https://e.dev/x.',
    'Rebase: *.ts with the guide, or https://e.dev/x.'
  ],
  ['日本語**太字**です 👩‍👩‍👧 cafe\u0301 **bold tail** end', '日本語太字です 👩‍👩‍👧 café bold tail end']
])('shows %j without changing its meaning', (source, shown = source) => {
  const show = (cols: number, questions: object[]) =>
    paint(
      <ClarifyPrompt
        cols={cols}
        onCancel={() => {}}
        onQuestionAnswer={() => {}}
        req={{ questions, requestId: 'r1' } as never}
        t={DEFAULT_THEME}
      />
    )

  const squash = (text: string) => text.replace(/\s+/g, '')
  const wide = show(100, [
    { choices: [source, 'No'], qid: 'q1', question: source },
    { choices: [], qid: 'q2', question: source }
  ])

  for (const line of shown.split('\n')) {
    expect(wide.split(line).length, line).toBeGreaterThan(2) // the question and the choice
  }

  expect(wide).toContain(`· ${shown.split('\n')[0]}`) // the question that is not open yet

  for (const cols of [26, 31, 44]) {
    expect(squash(show(cols, [{ choices: [], qid: 'q1', question: source }]))).toContain(squash(`▸ ${shown}`))
  }
})
