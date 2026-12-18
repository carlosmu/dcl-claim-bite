import ReactEcs, { UiEntity } from '@dcl/sdk/react-ecs'
import { Color4 } from '@dcl/sdk/math'

import { BitmapText } from './bitmap-text'
import { getFireworksCard, getFireworksMessageFade } from '../mining/fireworks-camera'

// The card over the fireworks' shot: the season's greeting, or a jackpot (mining/fireworks-camera.ts, which times it and says which).

const FONT_SIZE = 42
/** Who sends it, small, under the greeting. */
const SIGNATURE_FONT_SIZE = 22
const SIGNATURE_GAP = 6
const SIGNATURE_COLOR = Color4.create(1, 0.95, 0.85, 1)
/** The mayor, at the card's left and standing on its bottom edge: HD_icons.png B5, whose picture is cut flat there. */
const MAYOR_SIZE = 128
const ICONS_ATLAS = 'assets/images/HD_icons.png'
const ICONS_GRID = 8
/** UVs of one cell, letter = column, number = row, like ui.tsx's atlasCell. */
function iconUvs(column: number, row: number): number[] {
    const size = 1 / ICONS_GRID
    const u = (column - 1) * size
    const v = 1 - row * size
    return [u, v, u, v + size, u + size, v + size, u + size, v]
}
const MAYOR_UVS = iconUvs(2, 5) // B5

/** Off the bottom of the screen: under the fireworks, which fill the middle. */
const BOTTOM = '16%'
const TEXT_COLOR = Color4.create(1, 0.85, 0.48, 1)
// The box behind it, so it reads over a bright sky or sand.
const BOX_COLOR = Color4.create(0.55, 0.07, 0.1, 0.9)
const BORDER_COLOR = Color4.create(1, 0.78, 0.25, 1)
/** The fade goes in a few steps: recolouring text every frame stalls mobile (see orePopup in ui.tsx). */
const FADE_STEPS = 6

const faded = (color: Color4, alpha: number) => Color4.create(color.r, color.g, color.b, color.a * alpha)

export function fireworksMessage() {
    const alpha = Math.ceil(getFireworksMessageFade() * FADE_STEPS) / FADE_STEPS
    if (alpha <= 0) return null
    const card = getFireworksCard()
    return (
        <UiEntity
            uiTransform={{
                positionType: 'absolute',
                position: { bottom: BOTTOM, left: 0 },
                width: '100%',
                flexDirection: 'column',
                alignItems: 'center'
            }}
        >
            <UiEntity
                uiTransform={{
                    flexDirection: 'row',
                    alignItems: 'flex-end',
                    padding: { left: 8, right: 48 },
                    borderRadius: 20,
                    borderWidth: 4,
                    borderColor: faded(BORDER_COLOR, alpha)
                }}
                uiBackground={{ color: faded(BOX_COLOR, alpha) }}
            >
                <UiEntity
                    uiTransform={{ width: MAYOR_SIZE, height: MAYOR_SIZE, flexShrink: 0, margin: { top: 12, right: 16 } }}
                    uiBackground={{ texture: { src: ICONS_ATLAS }, textureMode: 'stretch', uvs: MAYOR_UVS, color: faded(Color4.White(), alpha) }}
                />
                <UiEntity uiTransform={{ flexDirection: 'column', alignItems: 'flex-start', alignSelf: 'center', flexShrink: 0, padding: { top: 18, bottom: 18 } }}>
                    <BitmapText value={card.title()} fontSize={FONT_SIZE} color={faded(TEXT_COLOR, alpha)} />
                    <BitmapText
                        value={card.line()}
                        fontSize={SIGNATURE_FONT_SIZE}
                        color={faded(SIGNATURE_COLOR, alpha)}
                        uiTransform={{ margin: { top: SIGNATURE_GAP } }}
                    />
                </UiEntity>
            </UiEntity>
        </UiEntity>
    )
}
