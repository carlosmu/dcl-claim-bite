import { copyToClipboard, openExternalUrl } from '~system/RestrictedActions'

import { t } from '../i18n'
import type { Wish } from './wish-tree'

// The share button on a wish: opens X in the player's browser with a post about the wish already
// written. The player reviews it and posts it themselves; nothing is posted from here. The copy
// button beside it puts the same post on the clipboard, for a browser that is not logged in to X
// (the default one Decentraland opens, 2026-12-18) or for anywhere else.

/**
 * The ID of the post every shared wish answers, so they all gather in one thread: the number at the
 * end of its link (x.com/<user>/status/<ID>). Empty: each wish is a post of its own.
 */
export const WISH_THREAD_POST_ID: string = '2133587871726449076'

/** The page each post links to. X shows its picture (the scene's thumbnail) under the post. */
const WISH_SHARE_LINK = 'https://decentraland.org/places/world/?name=claimbite.dcl.eth'

const POST_MAX_LENGTH = 280
/** X counts every link as 23 characters, plus the space before it. */
const POST_LINK_LENGTH = 24

/** What a character counts for in X's limit: 1 for most alphabets, 2 for the rest (Chinese, Japanese, Korean, emoji). */
function postWeight(char: string): number {
  const code = char.codePointAt(0) ?? 0
  return code <= 4351 || (code >= 8192 && code <= 8205) || (code >= 8208 && code <= 8223) || (code >= 8242 && code <= 8247) ? 1 : 2
}

function postLength(text: string): number {
  return Array.from(text).reduce((sum, char) => sum + postWeight(char), 0)
}

/** Without halves of a character (an emoji cut by the wish's length limit), which encodeURIComponent throws on. */
function wholeCharacters(text: string): string {
  return Array.from(text)
    .filter((char) => char.length > 1 || char < '\uD800' || char > '\uDFFF')
    .join('')
}

/** `text` cut to what fits in `room`, with an ellipsis if anything was cut. */
function fitPost(text: string, room: number): string {
  if (postLength(text) <= room) return text
  const ellipsis = '…'
  let left = room - postWeight(ellipsis)
  let kept = ''
  for (const char of Array.from(text)) {
    left -= postWeight(char)
    if (left < 0) break
    kept += char
  }
  return kept.trimEnd() + ellipsis
}

/** The post about this wish, in the player's language, without the link: cut to fit X with it. */
function wishPostText(wish: Wish): string {
  const name = wholeCharacters(wish.name)
  const room = POST_MAX_LENGTH - POST_LINK_LENGTH - postLength(t('wish.shareText', { name, text: '' }))
  return t('wish.shareText', { name, text: fitPost(wholeCharacters(wish.text), room) })
}

/** The X link that opens the post about this wish, in the player's language. */
export function wishShareUrl(wish: Wish): string {
  const text = wishPostText(wish)
  const params = [`text=${encodeURIComponent(text)}`, `url=${encodeURIComponent(WISH_SHARE_LINK)}`]
  if (WISH_THREAD_POST_ID !== '') params.push(`in_reply_to=${WISH_THREAD_POST_ID}`)
  return `https://x.com/intent/tweet?${params.join('&')}`
}

/** Puts the post on the clipboard, the link after it, as X would show it. Not as a reply to the thread. */
export function copyWishPost(wish: Wish): void {
  copyToClipboard({ text: `${wishPostText(wish)} ${WISH_SHARE_LINK}` }).catch((error) => console.log(`[wish-share] could not copy: ${error}`))
}

/** Opens X with the post written; the explorer asks the player before leaving for the browser. */
export function shareWish(wish: Wish): void {
  openExternalUrl({ url: wishShareUrl(wish) }).catch((error) => console.log(`[wish-share] could not open X: ${error}`))
}
