import { environmentCatalog } from './environment/environment-catalog';
import type { RendererLook } from './look';

// Stages that only the game look has, with the names the game gives them (BeatLeader-Replayer,
// crates/bsr-shell-play/src/environment.rs)
const gameEnvironmentCatalog = [
  ...environmentCatalog,
  { id: 'TutorialEnvironment', title: 'Tutorial' },
  { id: 'MultiplayerEnvironment', title: 'Multiplayer' },
  { id: 'QueenEnvironment', title: 'Queen' },
  { id: 'TheRollingStonesEnvironment', title: 'The Rolling Stones' },
  { id: 'RockMixtapeEnvironment', title: 'Rock Mixtape' },
  { id: 'PyroEnvironment', title: 'Fall Out Boy' },
  { id: 'Panic2Environment', title: 'Panic 2.0' },
  { id: 'BritneyEnvironment', title: 'Britney Spears' },
  { id: 'Monstercat2Environment', title: 'Monstercat 2.0' },
  { id: 'MetallicaEnvironment', title: 'Metallica' },
  { id: 'Halloween2Environment', title: 'Spoooky' },
  { id: 'Halloween2026Environment', title: 'Ghastly' },
  { id: 'LinkinPark2Environment', title: 'Linkin Park 2.0' },
  { id: 'ColdplayEnvironment', title: 'Coldplay' },
  { id: 'ProdigyEnvironment', title: 'Prodigy' },
  { id: 'HipHopMixtape2Environment', title: 'Hip Hop Mixtape 2' },
  { id: 'PrismEnvironment', title: 'Prism' },
];

export function environmentsForLook(look: RendererLook): readonly { id: string; title: string }[] {
  return look === 'game' ? gameEnvironmentCatalog : environmentCatalog;
}
