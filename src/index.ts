import { isServer } from '@dcl/sdk/network'

// Loaded for its side effect, and it has to be from here. `defineComponent` only works while
// the engine still accepts components — that window closes before main() runs. The server
// half arrives through a dynamic import inside main(), which is already too late, so the
// component is declared here instead, at module load, where both runtimes reach it in time.
import './shared/net/heartbeat'
import './shared/net/market-sync'
import './shared/net/mule-yard-sync'
import './shared/net/held-picks-sync'
import './shared/net/property-lots-sync'
import './shared/net/tiers-sync'
import './shared/net/town-titles-sync'
import './shared/net/casino-sync'
import './shared/net/reward-stock-sync'
import './shared/net/wish-tree-sync'
import './shared/net/protocol'
// Scene Feedback starts on import, on both halves: the client asks, the server stores the CSV.
import './scene-feedback'

import { setupUi } from './ui'
import { setupRocks } from './mining/rocks'
import { setupBank } from './bank/bank'
import { setupShop } from './shop/shop'
import { setupCasino } from './casino/casino'
import { setupLandOffice } from './land-office/land-office'
import { setupClaimOffice } from './claim-office/claim-office'
import { setupTailorShop } from './tailor-shop/tailor-shop'
import { setupProperties } from './land-office/properties'
import { setupOwnerCard } from './land-office/owner-card'
import { setupMule } from './mule/mule'
import { setupMuleSmoke } from './mule/mule-smoke'
import { setupMayor } from './mayor/mayor'
import { setupHeldPicks } from './player/held-pick'
import { setupNametags } from './player/nametags'
import { setupMusic } from './world/music'
import { setupTumbleweeds } from './world/tumbleweeds'
import { setupSceneBounds } from './world/scene-bounds'
import { setupIsometricCamera } from './world/isometric-camera'
import { setupTouchControls } from './world/touch-controls'
import { setupServerLink } from './net/server-link'
import { setupConnectionWatch } from './ui/connection-watch'
import { setupDeployStamp } from './net/deploy-stamp'
import { setupEconomyLink } from './net/economy-link'
import { setupCampaignLink } from './net/campaign-link'
import { setupLoginCampaignLink } from './net/login-campaign-link'
import { setupLanguageLink } from './net/language-link'
import { setupSoundLink } from './net/sound-link'
import { setupNotifyLink } from './net/notify-link'
import { setupGamePhase } from './world/game-phase'
import { setupPlaytest } from './playtest'
import { skipTitleCard } from './ui/intro-screen'
import { DEBUG_SKIP_INTRO } from './shared/debug-flags'
import { setupLocalPreview } from './shared/local-preview'
import { setupTownBoard3d } from './world/town-board-3d'
import { setupWishTree } from './world/wish-tree'

// One bundle, two runtimes. The server runs this same file headlessly, so everything that
// draws, plays or listens has to sit behind the isServer() branch — on the server there is
// no screen and no avatar, and touching a rendering component there is a crash waiting.
//
// The server half is imported dynamically so the client never pulls it into its bundle.
export async function main() {
    setupLocalPreview()

    if (isServer()) {
        const { server } = await import('./server/server')
        server()
        return
    }

    setupServerLink()
    setupConnectionWatch()
    setupDeployStamp()
    setupEconomyLink()
    setupCampaignLink()
    setupLoginCampaignLink()
    setupLanguageLink()
    setupSoundLink()
    setupNotifyLink()
    setupGamePhase()
    setupMusic()
    if (DEBUG_SKIP_INTRO) skipTitleCard()
    setupIsometricCamera()
    setupTouchControls()
    setupSceneBounds()
    setupRocks()
    setupBank()
    setupShop()
    setupCasino()
    setupLandOffice()
    setupClaimOffice()
    setupTailorShop()
    setupProperties()

    setupTownBoard3d()
    setupWishTree()
    setupOwnerCard()
    setupMule()
    setupMuleSmoke()
    setupMayor()
    setupTumbleweeds()
    setupHeldPicks()
    setupNametags()
    setupUi()
    setupPlaytest()
}
