export type Emotion = "neutral" | "happy" | "amused" | "tender" | "curious" | "thinking" | "surprised" | "concerned" | "sad" | "proud" | "playful";
export type GestureName = "open_palm" | "offer" | "beat" | "count" | "hand_chest" | "shrug" | "wave" | "small_bow" | "think";
export interface Plan {
  emotion: Emotion; intensity: number; head: "still" | "nod" | "shake" | "tilt_left" | "tilt_right"; gaze: "user" | "away" | "down" | "up";
  gestures: { name: GestureName; sentence: number; energy: number }[]; source: "model" | "rules";
}
export interface Viseme { t: number; d: number; v: string }
export type Mode = "idle" | "listening" | "thinking" | "speaking";
