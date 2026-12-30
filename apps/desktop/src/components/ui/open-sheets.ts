import { atom } from 'nanostores'
import { useLayoutEffect, useState } from 'react'

import { useRootAttribute } from '@/lib/root-attribute'
import { TOAST_FLOOR_HEIGHT } from '@/lib/toast-floor'

/** The open right-hand sheets, the newest last. Notices move into it (components/notifications.tsx): a
 *  sheet keeps the keyboard inside, so a notice beside it could be read but not reached. */
export const $openSheets = atom<readonly HTMLElement[]>([])

const footerOf = (sheet: HTMLElement) => sheet.querySelector<HTMLElement>(':scope > [data-sheet-footer]')

/** Names an open sheet, and keeps notices above the footer that is its direct child. */
export function useOpenSheet(open: boolean, sheet: HTMLElement | null) {
  const [footer, setFooter] = useState<HTMLElement | null>(null)

  useRootAttribute('data-toast-floor', footer !== null)

  useLayoutEffect(() => {
    if (!open || !sheet) {
      return
    }

    // A sheet can swap its footer while it is open.
    const find = () => setFooter(footerOf(sheet))
    const observer = new MutationObserver(find)
    observer.observe(sheet, { childList: true })
    find()
    $openSheets.set([...$openSheets.get(), sheet])

    return () => {
      observer.disconnect()
      setFooter(null)
      $openSheets.set($openSheets.get().filter(other => other !== sheet))
    }
  }, [open, sheet])

  useLayoutEffect(() => {
    if (!footer) {
      return
    }

    const { style } = document.documentElement
    const publish = () => style.setProperty(TOAST_FLOOR_HEIGHT, `${footer.offsetHeight}px`)
    const observer = new ResizeObserver(publish)
    observer.observe(footer)
    publish()

    return () => {
      observer.disconnect()
      style.removeProperty(TOAST_FLOOR_HEIGHT)
    }
  }, [footer])
}
