/**
 * Ghost's design system: the ghost, the marks, the shared parts and the plain functions behind them.
 * How they are used is docs/design/visual-language.md. "Graphite" is the name the look was first
 * built under. Import the stylesheet once at the app root:
 *   import "@ghost/ui/graphite.css"; // or graphite-tokens.css for the variables alone
 */

export {
  createFrameClock,
  createStepClock,
  type FrameClock,
  type FrameHost,
  frameClock,
  type StepClock,
  type StepHost,
  stepClock,
} from "../frameClock";
export { glideChosen } from "../glide";
export { AgentLogo, type AgentLogoProps, LogoSymbol, logoViewBox } from "./AgentLogo";
export { AgentMark, type AgentMarkProps, agentCode, logoSide } from "./AgentMark";
export { AGENT_LOGOS, type AgentLogo as AgentLogoData, agentLogo } from "./agentLogos";
export { type AgentPicture, type LearnedAgent, learnAgentMarks } from "./agentMarks";
// BotMark has an entry of its own, @ghost/ui/bot-mark: its app icons are files, and only what shows
// them carries them.
export { ASSISTANTS, BOTS, type BotId, type BotKind, botKind, botNamed } from "./bots";
export { CopyButton, type CopyButtonProps } from "./CopyButton";
export { Ghost, type GhostHandle, GhostLine, type GhostProps } from "./Ghost";
export {
  type FlyOptions,
  type GhostFlier,
  ghostFlier,
  perchIn,
  poseIn,
} from "./ghostFlier";
export {
  bezierEase,
  type FlightOptions,
  type FlightPoint,
  type FlightPose,
  flightPose,
  flightTime,
  GHOST_RATIO,
  sail,
} from "./ghostFlight";
export type { GhostMood, GhostStance } from "./ghostLife";
export {
  GHOST_LAYERS,
  GHOST_REST,
  type GhostParts,
  type GhostPose,
  ghostParts,
} from "./ghostPose";
export { Keycap, type KeycapProps } from "./Keycap";
export { Logo, type LogoProps, Wordmark, type WordmarkProps } from "./Logo";
export {
  APP_ICON,
  LOCKUP,
  LOGO_CAP,
  LOGO_COLOR,
  LOGO_EYES,
  LOGO_INK_PATH,
  LOGO_LINE_PATHS,
  LOGO_SMALL_MAX,
  LOGO_TILE,
  LOGO_UNDER,
  LOGO_VIEWBOX,
  type LogoPart,
  logoParts,
  WORDMARK_PATH,
  WORDMARK_WIDTH,
} from "./logoPaths";
export { Meter, type MeterProps } from "./Meter";
export { ModelMark, type ModelMarkProps } from "./ModelMark";
export { MODEL_MAKERS, type ModelMaker, type ModelMakerId, modelMaker } from "./modelMakers";
export {
  type LoaderTempo,
  type LoaderTone,
  PixelLoader,
  type PixelLoaderProps,
  StillPicture,
} from "./PixelLoader";
export {
  gridPath,
  gridRects,
  LOADER_ORDER,
  LOADER_STEP_MS,
  loaderFrame,
  type PixelRect,
} from "./pixels";
export { StatusDot, type StatusDotProps, type StatusTone } from "./StatusDot";
export { swatch } from "./swatch";
export {
  contrastRatio,
  GRAPHITE_COLORS,
  GRAPHITE_DURATIONS,
  GRAPHITE_EASINGS,
  GRAPHITE_LIGHT_COLORS,
  GRAPHITE_STAGGERS,
  GRAPHITE_THEMES,
  type GraphiteColor,
  relativeLuminance,
} from "./tokens";
