import type { Keyboard } from "./api";

export interface Incoming { userId: string; chatId: string; username?: string; text: string; botUsername?: string }
export interface Reply { text: string; keyboard?: Keyboard }
