import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { expect, it } from 'vitest'

import { deriveDraftTitle } from './draft-title'

// The same file drives tests/agent/test_title_generator.py: the label a draft shows before
// the first send must be the title the backend then stores.
const corpus: [string, string][] = JSON.parse(
  readFileSync(resolve(__dirname, '../../../../tests/fixtures/instant_title_corpus.json'), 'utf8')
)

it.each([...corpus, ['/skin `really` dark', 'really dark']])('names a draft past its markup: %j', (text, expected) => {
  expect(deriveDraftTitle(text)).toBe(expected)
})
