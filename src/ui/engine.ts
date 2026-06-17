import type { AudioEnvironment } from '../audio/context.ts'
import type { ToneEngine } from '../audio/tone.ts'

/** The live audio objects, created once on the intro gesture and shared. */
export interface Engine {
  env: AudioEnvironment
  tone: ToneEngine
}
