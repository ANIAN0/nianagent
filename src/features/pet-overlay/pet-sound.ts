/** 零外部音频依赖的轻量 WebAudio 软萌反馈音（极低音量、温润不刺耳）。 */
export type PetSoundKind = "press" | "release" | "rua" | "success" | "alert"

let sharedCtx: AudioContext | null = null

function audioContext(): AudioContext | null {
  if (typeof window === "undefined") return null
  const Ctor =
    window.AudioContext ||
    (window as Window & { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext
  if (!Ctor) return null
  if (!sharedCtx) {
    try {
      sharedCtx = new Ctor()
    } catch {
      return null
    }
  }
  if (sharedCtx.state === "suspended") {
    void sharedCtx.resume().catch(() => {})
  }
  return sharedCtx
}

function playTone(
  ctx: AudioContext,
  startFreq: number,
  endFreq: number,
  duration: number,
  gainPeak: number,
  delay = 0,
  type: OscillatorType = "sine"
): void {
  const now = ctx.currentTime + delay
  const osc = ctx.createOscillator()
  const gain = ctx.createGain()
  osc.type = type
  osc.frequency.setValueAtTime(startFreq, now)
  osc.frequency.exponentialRampToValueAtTime(endFreq, now + duration)

  gain.gain.setValueAtTime(0.0001, now)
  gain.gain.exponentialRampToValueAtTime(gainPeak, now + 0.015)
  gain.gain.exponentialRampToValueAtTime(0.0001, now + duration)

  osc.connect(gain)
  gain.connect(ctx.destination)
  osc.start(now)
  osc.stop(now + duration + 0.02)
}

export function playPetSound(kind: PetSoundKind, muted: boolean): void {
  if (muted) return
  const ctx = audioContext()
  if (!ctx) return

  try {
    if (kind === "press") {
      playTone(ctx, 420, 290, 0.075, 0.045, 0, "sine")
    } else if (kind === "release") {
      playTone(ctx, 340, 520, 0.09, 0.04, 0, "sine")
    } else if (kind === "rua") {
      playTone(ctx, 520, 660, 0.11, 0.04, 0, "triangle")
      playTone(ctx, 660, 790, 0.12, 0.032, 0.07, "sine")
    } else if (kind === "success") {
      playTone(ctx, 523.25, 523.25, 0.11, 0.04, 0, "sine")
      playTone(ctx, 659.25, 783.99, 0.18, 0.04, 0.08, "sine")
    } else if (kind === "alert") {
      playTone(ctx, 587.33, 698.46, 0.12, 0.045, 0, "triangle")
    }
  } catch {
    // ignore audio playback errors
  }
}
