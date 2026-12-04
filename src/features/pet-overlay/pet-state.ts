export type PetMood =
  | "idle"
  | "thinking"
  | "working"
  | "attention"
  | "success"
  | "error"
  | "sleep"
  | "poked"
  | "petted"

export const HEAD_PAT_MS = 2200
export const MAP_CYCLE_MS = 5200

export type PetSize = "sm" | "md" | "lg"
export type DockSide = "left" | "right"
export type DockMode = "edge" | "free"
export type PowerSaveMode = "auto" | "on" | "off"
export type SessionSource = "all" | "moon" | "codex" | "antigravity"
export type CopyMode = "id" | "prompt"

export interface PetPreferences {
  size: PetSize
  edgePeek: boolean
  muteBubbles: boolean
  muteSounds: boolean
  avoidFullscreen: boolean
  dockSide: DockSide
  dockMode: DockMode
  roamEnabled: boolean
  powerSave: PowerSaveMode
  opacity: number
  pinnedMoods: PetMood[]
}

/** 角色包媒体项：既支持静态 WebP/PNG，也预留透明 WebM 循环动作无缝扩展 */
export interface PetMediaAsset {
  kind: "image" | "video" | "strip"
  src: string
  poster?: string
}

export interface PetMoodMeta {
  id: PetMood
  label: string
  media: PetMediaAsset
  ringColor: string
  auraColor: string
  quotes: string[]
}

export interface PetCharacterPack {
  id: string
  name: string
  moods: Record<PetMood, PetMoodMeta>
  idleChatter: string[]
}

export const PET_SIZE_PX: Record<PetSize, number> = {
  sm: 108,
  md: 140,
  lg: 176,
}

export const SHIMA_RIN_PACK: PetCharacterPack = {
  id: "shima-rin-chibi",
  name: "志摩凛（冬日露营）",
  idleChatter: [
    "今天风不大，适合露营",
    "泡杯热茶再继续吧",
    "篝火好像还很旺呢",
    "偶尔放空一下也不错",
    "富士山今天应该很清楚",
  ],
  moods: {
    idle: {
      id: "idle",
      label: "待机",
      media: { kind: "strip", src: "/pet-rin/tea.webp" },
      ringColor: "#5e8c7a",
      auraColor: "rgba(255, 226, 186, 0.24)",
      quotes: ["今天也很安静呢", "泡杯热茶慢慢来", "风不大，适合独处"],
    },
    thinking: {
      id: "thinking",
      label: "思考",
      media: { kind: "image", src: "/pet-rin/thinking.webp" },
      ringColor: "#4176e6",
      auraColor: "rgba(116, 162, 255, 0.26)",
      quotes: ["查一下路线……", "先看看地图", "稍微确认一下"],
    },
    working: {
      id: "working",
      label: "忙碌",
      media: { kind: "strip", src: "/pet-rin/map.webp" },
      ringColor: "#e6933a",
      auraColor: "rgba(246, 166, 78, 0.34)",
      quotes: ["再核对一下地图", "正在标记路线", "专心处理中"],
    },
    attention: {
      id: "attention",
      label: "提醒",
      media: { kind: "image", src: "/pet-rin/attention.webp" },
      ringColor: "#e05a4f",
      auraColor: "rgba(240, 114, 102, 0.32)",
      quotes: ["这边有新动态", "等你确认一下", "会话更新了"],
    },
    success: {
      id: "success",
      label: "完成",
      media: { kind: "image", src: "/pet-rin/success.webp" },
      ringColor: "#3aa675",
      auraColor: "rgba(250, 204, 112, 0.36)",
      quotes: ["搞定了，喝口热茶吧", "很顺利呢", "交接准备好了"],
    },
    error: {
      id: "error",
      label: "告警",
      media: { kind: "image", src: "/pet-rin/error.webp" },
      ringColor: "#d94848",
      auraColor: "rgba(155, 198, 255, 0.34)",
      quotes: ["……有点冷，出状况了", "好像连不上了", "负载有点高呢"],
    },
    sleep: {
      id: "sleep",
      label: "休眠",
      media: { kind: "image", src: "/pet-rin/sleep.webp" },
      ringColor: "#7c8594",
      auraColor: "rgba(138, 148, 184, 0.22)",
      quotes: ["先眯一会儿……", "围巾好暖……"],
    },
    petted: {
      id: "petted",
      label: "摸头",
      media: { kind: "strip", src: "/pet-rin/pat.webp" },
      ringColor: "#b85d6f",
      auraColor: "rgba(229, 134, 152, 0.30)",
      quotes: [
        "……别揉丸子头了",
        "嗯，手还挺暖和的",
        "头发要被揉乱了啦",
        "……就一下哦",
      ],
    },
    poked: {
      id: "poked",
      label: "互动",
      media: { kind: "image", src: "/pet-rin/poked.webp" },
      ringColor: "#b85d6f",
      auraColor: "rgba(229, 134, 152, 0.30)",
      quotes: ["别戳团子……", "热茶要洒了", "……干嘛"],
    },
  },
}

export const PET_MOODS = SHIMA_RIN_PACK.moods

export const PET_MOOD_LIST: PetMood[] = [
  "idle",
  "thinking",
  "working",
  "attention",
  "success",
  "error",
  "sleep",
  "poked",
  "petted",
]

const PREFS_KEY = "moon.pet-overlay.prefs.v1"

const DEFAULT_PREFS: PetPreferences = {
  size: "md",
  edgePeek: false,
  muteBubbles: false,
  muteSounds: false,
  avoidFullscreen: true,
  dockSide: "right",
  dockMode: "edge",
  roamEnabled: false,
  powerSave: "auto",
  opacity: 1,
  pinnedMoods: ["idle", "working", "petted"],
}

export function loadPetPreferences(): PetPreferences {
  try {
    const raw = window.localStorage.getItem(PREFS_KEY)
    if (!raw) return DEFAULT_PREFS
    const parsed = JSON.parse(raw) as Partial<PetPreferences>
    const pinned = Array.isArray(parsed.pinnedMoods)
      ? parsed.pinnedMoods.filter((m): m is PetMood =>
          PET_MOOD_LIST.includes(m as PetMood)
        )
      : DEFAULT_PREFS.pinnedMoods
    const opacity =
      typeof parsed.opacity === "number" &&
      Number.isFinite(parsed.opacity) &&
      parsed.opacity >= 0.55 &&
      parsed.opacity <= 1
        ? parsed.opacity
        : DEFAULT_PREFS.opacity
    return {
      size:
        parsed.size === "sm" || parsed.size === "md" || parsed.size === "lg"
          ? parsed.size
          : DEFAULT_PREFS.size,
      edgePeek:
        typeof parsed.edgePeek === "boolean"
          ? parsed.edgePeek
          : DEFAULT_PREFS.edgePeek,
      muteBubbles:
        typeof parsed.muteBubbles === "boolean"
          ? parsed.muteBubbles
          : DEFAULT_PREFS.muteBubbles,
      muteSounds:
        typeof parsed.muteSounds === "boolean"
          ? parsed.muteSounds
          : DEFAULT_PREFS.muteSounds,
      avoidFullscreen:
        typeof parsed.avoidFullscreen === "boolean"
          ? parsed.avoidFullscreen
          : DEFAULT_PREFS.avoidFullscreen,
      dockSide:
        parsed.dockSide === "left" || parsed.dockSide === "right"
          ? parsed.dockSide
          : DEFAULT_PREFS.dockSide,
      dockMode:
        parsed.dockMode === "edge" || parsed.dockMode === "free"
          ? parsed.dockMode
          : DEFAULT_PREFS.dockMode,
      roamEnabled:
        typeof parsed.roamEnabled === "boolean"
          ? parsed.roamEnabled
          : DEFAULT_PREFS.roamEnabled,
      powerSave:
        parsed.powerSave === "auto" ||
        parsed.powerSave === "on" ||
        parsed.powerSave === "off"
          ? parsed.powerSave
          : DEFAULT_PREFS.powerSave,
      opacity,
      pinnedMoods: pinned,
    }
  } catch {
    return DEFAULT_PREFS
  }
}

export function savePetPreferences(prefs: PetPreferences): void {
  try {
    window.localStorage.setItem(PREFS_KEY, JSON.stringify(prefs))
  } catch {
    // ignore storage quota failure
  }
}

export function pickFromList(list: string[], seed?: number): string {
  if (list.length === 0) return ""
  const index =
    seed !== undefined
      ? Math.abs(seed) % list.length
      : Math.floor(Math.random() * list.length)
  return list[index] ?? list[0] ?? ""
}

export function pickMoodQuote(mood: PetMood, seed?: number): string {
  return pickFromList(SHIMA_RIN_PACK.moods[mood].quotes, seed)
}
