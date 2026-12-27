// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { ColorSwatches } from './color-swatches'

afterEach(cleanup)

describe('ColorSwatches', () => {
  // A container wider than the grid stretches the columns past the fixed-size
  // swatches. jsdom has no layout, so this checks the class that keeps the
  // leftover space equal on both sides.
  it('centers the swatches in their columns', () => {
    render(<ColorSwatches clearLabel="No color" onChange={() => {}} swatches={['#ff0000', '#00ff00']} value={null} />)

    const grid = screen.getByRole('button', { name: '#ff0000' }).parentElement

    expect(grid?.classList.contains('justify-items-center')).toBe(true)
  })
})
